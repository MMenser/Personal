// Fire counter and guestbook: a public number that visitors bump by pressing
// the 🔥 button on the site, plus a "sign your name" field. The two are
// independent. Zero dependencies. Binds to localhost only; nginx forwards
// /fire and /fire/sign to it, and the Cloudflare Tunnel is the only way in.
//
//   GET  /fire       -> 200 {"count": N}
//   POST /fire       -> 200 {"count": N}  (429 with the current count if this IP is over its daily limit)
//   POST /fire/sign  -> 200 {"ok": true}  body {"name": "..."}, 1-32 characters
//                       (400 bad name, 429 over the daily limit)
//
// Every accepted fire and signature is appended to LOG_FILE on the Pi, one JSON
// line each: {"at", "action": "fire" | "sign", "ip", "name"?}. The log is never
// served back; only the count is public.
//
// The site allows one of each per browser (localStorage). The server can't tell
// browsers apart, so it only caps each action per IP, loosely, because a dorm
// or campus network can put many real people behind one address.
import { createServer } from "node:http";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 8789);
const DATA_FILE = path.resolve(process.env.DATA_FILE ?? "data/fire.json");
const LOG_FILE = path.resolve(process.env.LOG_FILE ?? path.join(path.dirname(DATA_FILE), "fire-log.jsonl"));
const MAX_NAME_CHARS = 32;
const MAX_BODY_BYTES = 1024;
const MAX_PER_IP = Number(process.env.MAX_PER_IP ?? 3); // per action: 3 fires and 3 signatures
const IP_WINDOW_MS = 24 * 60 * 60 * 1000;

// Browsers always send Origin on a POST. Rejecting other sites' origins stops a
// third-party page from making its visitors' browsers send fire. Requests with
// no Origin (curl) are allowed; the per-IP cap still applies to them.
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ??
    "https://masonmenser.com,https://www.masonmenser.com,http://127.0.0.1:5180,http://localhost:5180")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

async function loadCount() {
  try {
    const { count } = JSON.parse(await readFile(DATA_FILE, "utf8"));
    return Number.isSafeInteger(count) && count >= 0 ? count : 0;
  } catch (err) {
    if (err.code === "ENOENT") return 0;
    throw err; // a corrupt file shouldn't silently reset the count to zero
  }
}

let count = await loadCount();

// Serialize writes, and write the count to a temp file then rename, so the file is never half-written.
let writeQueue = mkdir(path.dirname(DATA_FILE), { recursive: true }).then(() =>
  mkdir(path.dirname(LOG_FILE), { recursive: true }),
);
function saveCount() {
  writeQueue = writeQueue
    .then(async () => {
      const tmp = `${DATA_FILE}.tmp`;
      await writeFile(tmp, JSON.stringify({ count, updatedAt: new Date().toISOString() }) + "\n");
      await rename(tmp, DATA_FILE);
    })
    .catch((err) => console.error("Failed to save fire count:", err));
  return writeQueue;
}

// One JSON line per accepted fire or signature. Shares the write queue so lines never interleave.
function logEvent(action, ip, name) {
  const entry = { at: new Date().toISOString(), action, ip, ...(name ? { name } : {}) };
  writeQueue = writeQueue
    .then(() => appendFile(LOG_FILE, JSON.stringify(entry) + "\n", { mode: 0o600 }))
    .catch((err) => console.error("Failed to write fire log:", err));
  return writeQueue;
}

// Reads a small body; anything over MAX_BODY_BYTES is rejected (no one's name is that long).
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners("data");
        req.resume();
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Returns the cleaned name, or null if it's missing or invalid.
// Control characters are dropped and whitespace collapsed; the cap counts characters, not bytes.
function parseName(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  const raw = payload?.name;
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\p{Cc}|\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  const length = [...name].length;
  return length >= 1 && length <= MAX_NAME_CHARS ? name : null;
}

// Cloudflare sets CF-Connecting-IP to the real client; fall back to the socket for local testing.
const clientIp = (req) => req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "unknown";

// One per-IP daily allowance per action. take(ip) returns false once the IP is out.
function perIpLimit() {
  const byIp = new Map(); // ip -> { count, firstAt }
  // Drop expired entries so the map can't grow without bound.
  setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of byIp) if (now - entry.firstAt > IP_WINDOW_MS) byIp.delete(ip);
  }, 60 * 60 * 1000).unref();
  return (ip) => {
    const now = Date.now();
    const entry = byIp.get(ip);
    if (!entry || now - entry.firstAt > IP_WINDOW_MS) {
      byIp.set(ip, { count: 1, firstAt: now });
      return true;
    }
    if (entry.count >= MAX_PER_IP) return false;
    entry.count++;
    return true;
  };
}
const takeFire = perIpLimit();
const takeSignature = perIpLimit();

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname === "/health" && req.method === "GET") return send(res, 200, { ok: true });
  if (pathname !== "/fire" && pathname !== "/fire/sign") return send(res, 404, { error: "Not found" });

  if (pathname === "/fire" && req.method === "GET") return send(res, 200, { count });
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });

  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Forbidden" });

  if (pathname === "/fire/sign") return sign(req, res);

  req.resume(); // no body expected; drain anything sent
  const ip = clientIp(req);
  if (!takeFire(ip)) return send(res, 429, { count });
  count++;
  await saveCount();
  await logEvent("fire", ip);
  console.log(`Fire #${count} from ${ip}`);
  send(res, 200, { count });
}

async function sign(req, res) {
  let name;
  try {
    name = parseName(await readBody(req));
  } catch (err) {
    if (err.status === 413) return send(res, 413, { error: "Payload too large" });
    throw err;
  }
  if (name === null) return send(res, 400, { error: `Name must be 1-${MAX_NAME_CHARS} characters` });

  const ip = clientIp(req);
  if (!takeSignature(ip)) return send(res, 429, { error: "Too many signatures today" });
  await logEvent("sign", ip, name);
  console.log(`Signature from ${ip}`);
  send(res, 200, { ok: true });
}

createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: "Internal error" });
  });
}).listen(PORT, HOST, () => {
  console.log(`Fire counter listening on http://${HOST}:${PORT}, count ${count}, stored in ${DATA_FILE}, log ${LOG_FILE}`);
});
