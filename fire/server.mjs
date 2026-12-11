// Fire counter and guestbook: a public number that visitors bump by pressing
// the 🔥 button on the site, plus a "sign your name" field. The two are
// independent. Zero dependencies. Binds to localhost only; nginx forwards
// /fire and /fire/sign to it, and the Cloudflare Tunnel is the only way in.
//
//   GET    /fire       -> 200 {"count": N}
//   POST   /fire       -> 200 {"count": N, "receipt": "..."}  (429 with the current count if this IP
//                         is over its daily limit)
//   DELETE /fire       -> 200 {"count": N}  body {"receipt": "..."}: takes that fire back
//                         (404 with the current count if the receipt isn't active)
//   POST   /fire/sign  -> 200 {"ok": true, "receipt": "..."}  body {"name": "..."}, 1-32 characters
//                         (400 bad name, 429 over the daily limit)
//   DELETE /fire/sign  -> 200 {"ok": true}  body {"receipt": "..."}: removes that signature
//                         (404 if the receipt isn't active)
//
// Each fire and signature gets a random receipt that only the sending browser keeps,
// so only it can undo that fire or signature. DATA_FILE stores SHA-256 hashes of the
// active receipts, never the receipts themselves, along with the current signatures
// (the guestbook). Undoing also returns that IP's daily allowance.
//
// Every accepted action is appended to LOG_FILE on the Pi, one JSON line each:
// {"at", "action": "fire" | "unsend" | "sign" | "unsign", "ip", "name"?}. The log is
// history, so a removed signature's original "sign" line stays in it. Neither file is
// served back; only the count is public.
//
// The site allows one of each per browser (localStorage). The server can't tell
// browsers apart, so it only caps each action per IP, loosely, because a dorm
// or campus network can put many real people behind one address.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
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

// Browsers always send Origin on a POST or DELETE. Rejecting other sites' origins stops a
// third-party page from making its visitors' browsers send fire. Requests with
// no Origin (curl) are allowed; the per-IP cap still applies to them.
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ??
    "https://masonmenser.com,https://www.masonmenser.com,http://127.0.0.1:5180,http://localhost:5180")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

// { count, receipts: [sha256 hex of each active fire receipt],
//   signatures: [{ id: sha256 hex of its receipt, name, at }] }.
// Older files have no receipts; their fires just can't be taken back.
async function loadState() {
  try {
    const data = JSON.parse(await readFile(DATA_FILE, "utf8"));
    const count = Number.isSafeInteger(data.count) && data.count >= 0 ? data.count : 0;
    return {
      count,
      receipts: new Set(Array.isArray(data.receipts) ? data.receipts : []),
      signatures: Array.isArray(data.signatures) ? data.signatures : [],
    };
  } catch (err) {
    if (err.code === "ENOENT") return { count: 0, receipts: new Set(), signatures: [] };
    throw err; // a corrupt file shouldn't silently reset the count to zero
  }
}

let { count, receipts, signatures } = await loadState();
const hashReceipt = (receipt) => createHash("sha256").update(receipt).digest("hex");

// Serialize writes, and write the count to a temp file then rename, so the file is never half-written.
let writeQueue = mkdir(path.dirname(DATA_FILE), { recursive: true }).then(() =>
  mkdir(path.dirname(LOG_FILE), { recursive: true }),
);
function saveState() {
  writeQueue = writeQueue
    .then(async () => {
      const tmp = `${DATA_FILE}.tmp`;
      const state = { count, receipts: [...receipts], signatures, updatedAt: new Date().toISOString() };
      await writeFile(tmp, JSON.stringify(state) + "\n");
      await rename(tmp, DATA_FILE);
    })
    .catch((err) => console.error("Failed to save fire state:", err));
  return writeQueue;
}

// One JSON line per accepted action. Shares the write queue so lines never interleave.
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

// One per-IP daily allowance per action. take(ip) returns false once the IP is out;
// refund(ip) gives one back (used when a fire is taken back).
function perIpLimit() {
  const byIp = new Map(); // ip -> { count, firstAt }
  // Drop expired entries so the map can't grow without bound.
  setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of byIp) if (now - entry.firstAt > IP_WINDOW_MS) byIp.delete(ip);
  }, 60 * 60 * 1000).unref();
  const take = (ip) => {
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
  const refund = (ip) => {
    const entry = byIp.get(ip);
    if (entry && entry.count > 0) entry.count--;
  };
  return { take, refund };
}
const fireLimit = perIpLimit();
const signLimit = perIpLimit();

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname === "/health" && req.method === "GET") return send(res, 200, { ok: true });
  if (pathname !== "/fire" && pathname !== "/fire/sign") return send(res, 404, { error: "Not found" });

  if (pathname === "/fire" && req.method === "GET") return send(res, 200, { count });
  if (req.method !== "POST" && req.method !== "DELETE") return send(res, 405, { error: "Method not allowed" });

  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Forbidden" });

  if (pathname === "/fire/sign") return req.method === "DELETE" ? unsign(req, res) : sign(req, res);
  if (req.method === "DELETE") return unsend(req, res);

  req.resume(); // no body expected; drain anything sent
  const ip = clientIp(req);
  if (!fireLimit.take(ip)) return send(res, 429, { count });
  const receipt = randomBytes(18).toString("base64url");
  receipts.add(hashReceipt(receipt));
  count++;
  await saveState();
  await logEvent("fire", ip);
  console.log(`Fire #${count} from ${ip}`);
  send(res, 200, { count, receipt });
}

// Reads {"receipt": "..."} from the body and returns its hash, or sends a 400/413 and returns null.
async function readReceiptHash(req, res) {
  let receipt;
  try {
    receipt = JSON.parse(await readBody(req))?.receipt;
  } catch (err) {
    if (err.status === 413) send(res, 413, { error: "Payload too large" });
    else send(res, 400, { error: "Expected JSON with a receipt" });
    return null;
  }
  if (typeof receipt !== "string" || receipt.length > 64) {
    send(res, 400, { error: "Expected JSON with a receipt" });
    return null;
  }
  return hashReceipt(receipt);
}

async function unsend(req, res) {
  const hash = await readReceiptHash(req, res);
  if (!hash) return;
  if (!receipts.has(hash)) return send(res, 404, { count }); // unknown, or already taken back
  receipts.delete(hash);
  count = Math.max(0, count - 1);
  const ip = clientIp(req);
  fireLimit.refund(ip);
  await saveState();
  await logEvent("unsend", ip);
  console.log(`Fire taken back by ${ip}, now ${count}`);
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
  if (!signLimit.take(ip)) return send(res, 429, { error: "Too many signatures today" });
  const receipt = randomBytes(18).toString("base64url");
  signatures.push({ id: hashReceipt(receipt), name, at: new Date().toISOString() });
  await saveState();
  await logEvent("sign", ip, name);
  console.log(`Signature from ${ip}`);
  send(res, 200, { ok: true, receipt });
}

async function unsign(req, res) {
  const hash = await readReceiptHash(req, res);
  if (!hash) return;
  const index = signatures.findIndex((s) => s.id === hash);
  if (index === -1) return send(res, 404, { error: "No such signature" }); // unknown, or already removed
  const [removed] = signatures.splice(index, 1);
  const ip = clientIp(req);
  signLimit.refund(ip);
  await saveState();
  await logEvent("unsign", ip, removed.name);
  console.log(`Signature removed by ${ip}`);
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
