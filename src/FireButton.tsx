import React, { useEffect, useState } from "react";
import { ArrowRight, Check, Flame, PenLine, X } from "lucide-react";
import { siteOrigin } from "./siteOrigin";

// "Sign your name" field and flame "send fire" button, backed by fire/server.mjs.
// The two are independent. Each browser can have one signature and one fire out
// at a time; clicking the fire again takes it back, and the × on the signature
// removes it. localStorage remembers both.
//
// FIRE_KEY holds the receipt the server returned for this browser's fire; only
// that receipt can take the fire back. "1" means sent without a receipt (sent
// before receipts existed, or over the daily limit), which can't be taken back.
// SIGN_RECEIPT_KEY does the same for the signature; without it there's no ×.
const FIRE_KEY = "fire-sent";
const SIGNED_KEY = "fire-signed-name";
const SIGN_RECEIPT_KEY = "fire-sign-receipt";
const MAX_NAME_CHARS = 32; // matches the server's cap
const PLACEHOLDER = "sign your name, like a yearbook";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked (private mode in some browsers)
  }
};

const write = (key: string, value: string | null) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore; it just won't be remembered next visit
  }
};

export default function FireButton() {
  const [count, setCount] = useState<number | null>(null);
  const [receipt, setReceipt] = useState(() => read(FIRE_KEY));
  const [fireBusy, setFireBusy] = useState(false);
  const [pop, setPop] = useState(false);
  const [name, setName] = useState("");
  const [signedAs, setSignedAs] = useState(() => read(SIGNED_KEY));
  const [signReceipt, setSignReceipt] = useState(() => read(SIGN_RECEIPT_KEY));
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState(false);

  useEffect(() => {
    if (siteOrigin !== "pi") return;
    fetch("/fire", { cache: "no-store" })
      .then(res => (res.ok ? res.json() : null))
      .then(data => typeof data?.count === "number" && setCount(data.count))
      .catch(() => {});
  }, []);

  // The Netlify copy has no /fire backend.
  if (siteOrigin !== "pi") return null;

  const fired = receipt != null;
  const canUnsend = fired && receipt !== "1";

  const remember = (value: string | null) => {
    setReceipt(value);
    write(FIRE_KEY, value);
  };

  // Both directions update the button right away, then settle on the server's number.
  const sendFire = async () => {
    remember("1"); // placeholder until the server's receipt arrives
    setPop(true);
    setCount(c => (c == null ? c : c + 1));
    try {
      const res = await fetch("/fire", { method: "POST" });
      const data = await res.json().catch(() => null);
      // 429 means this network already sent its share today; it still counts as sent here.
      if (!res.ok && res.status !== 429) throw new Error(`HTTP ${res.status}`);
      if (typeof data?.count === "number") setCount(data.count);
      if (typeof data?.receipt === "string") remember(data.receipt);
    } catch {
      // Didn't reach the server: undo so they can try again.
      remember(null);
      setCount(c => (c == null ? c : c - 1));
    }
  };

  const unsendFire = async () => {
    const kept = receipt;
    remember(null);
    setCount(c => (c == null ? c : Math.max(0, c - 1)));
    try {
      const res = await fetch("/fire", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receipt: kept }),
      });
      const data = await res.json().catch(() => null);
      // 404: the server no longer has this fire, so it's already taken back.
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      if (typeof data?.count === "number") setCount(data.count);
    } catch {
      // Didn't reach the server: keep it sent.
      remember(kept);
      setCount(c => (c == null ? c : c + 1));
    }
  };

  const toggleFire = async () => {
    if (fireBusy || (fired && !canUnsend)) return;
    setFireBusy(true);
    try {
      await (fired ? unsendFire() : sendFire());
    } finally {
      setFireBusy(false);
    }
  };

  const sign = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || signing) return;
    setSigning(true);
    setSignError(false);
    try {
      const res = await fetch("/fire/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      // 429: this network already signed its share today; treat it as signed here (no receipt).
      if (!res.ok && res.status !== 429) throw new Error(`HTTP ${res.status}`);
      const data = await res.json().catch(() => null);
      const receipt = typeof data?.receipt === "string" ? data.receipt : null;
      setSignedAs(trimmed);
      write(SIGNED_KEY, trimmed);
      setSignReceipt(receipt);
      write(SIGN_RECEIPT_KEY, receipt);
    } catch {
      setSignError(true);
    } finally {
      setSigning(false);
    }
  };

  // Goes straight back to the sign field, with their name filled in so a typo is easy to fix.
  const removeSignature = async () => {
    if (!signReceipt || !signedAs || signing) return;
    const [keptName, keptReceipt] = [signedAs, signReceipt];
    setSigning(true);
    setSignedAs(null);
    write(SIGNED_KEY, null);
    setName(keptName);
    try {
      const res = await fetch("/fire/sign", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receipt: keptReceipt }),
      });
      // 404: the server no longer has this signature, so it's already gone.
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setSignReceipt(null);
      write(SIGN_RECEIPT_KEY, null);
    } catch {
      // Didn't reach the server: still signed.
      setSignedAs(keptName);
      write(SIGNED_KEY, keptName);
      setName("");
    } finally {
      setSigning(false);
    }
  };

  return (
    // Sign on the left (lines up with the headings), fire on the right (lines up with the
    // photo and graphs). On narrow screens fire wraps to its own line, still on the right (ml-auto).
    <div className="flex flex-wrap items-center justify-between gap-x-15 gap-y-3 text-sm text-neutral-500">
      {signedAs ? (
        // Green once signed, with a check, and a round × inside to remove the signature.
        <span
          className={`flex h-8 max-w-full items-center gap-2 rounded-full bg-emerald-50 pl-3 text-emerald-700 ring-1 ring-emerald-200 ${
            signReceipt ? "pr-1" : "pr-3"
          }`}
        >
          <Check size={14} aria-hidden className="shrink-0 text-emerald-500" />
          <span className="truncate">
            have a great summer <span className="font-medium text-emerald-800">{signedAs}!</span>
          </span>
          {signReceipt && (
            <button
              type="button"
              onClick={removeSignature}
              disabled={signing}
              aria-label="Remove signature"
              title="Remove signature"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-emerald-500 transition-colors hover:bg-emerald-100 hover:text-emerald-800"
            >
              <X size={14} aria-hidden />
            </button>
          )}
        </span>
      ) : (
        // A rounded "pill" with a pen icon and a round arrow button inside. It's only as wide
        // as its text: the placeholder, or the name once it's longer.
        <div className="flex max-w-full flex-col items-start gap-1">
          <form
            onSubmit={sign}
            className={`flex max-w-full items-center gap-2 rounded-full py-1 pl-3 pr-1 ring-1 transition ${
              signError
                ? "bg-white ring-red-300"
                : "bg-neutral-100 ring-transparent hover:bg-neutral-200/70 focus-within:bg-white focus-within:ring-emerald-300"
            }`}
          >
            <PenLine
              size={14}
              aria-hidden
              className={`shrink-0 transition-colors ${name.trim() ? "text-emerald-500" : "text-neutral-400"}`}
            />
            {/* Invisible copies of the placeholder and the name, stacked in one cell, set the
                width to whichever is longer: it never shrinks while typing, only grows past
                the placeholder. The input sits on top of them. */}
            <span className="grid min-w-0 overflow-hidden">
              <span aria-hidden className="invisible col-start-1 row-start-1 whitespace-pre pr-px">
                {PLACEHOLDER}
              </span>
              <span aria-hidden className="invisible col-start-1 row-start-1 whitespace-pre pr-px">
                {name}
              </span>
              <input
                type="text"
                size={1} // don't let the browser's default input width stretch the pill
                value={name}
                onChange={e => {
                  setName(e.target.value);
                  setSignError(false);
                }}
                maxLength={MAX_NAME_CHARS}
                placeholder={PLACEHOLDER}
                aria-label={PLACEHOLDER}
                aria-invalid={signError}
                autoComplete="name"
                className="col-start-1 row-start-1 w-full min-w-0 bg-transparent text-neutral-800 placeholder:text-neutral-400 focus:outline-none"
              />
            </span>
            {/* Light grey until there's a name, then green (darker on hover). */}
            <button
              type="submit"
              disabled={!name.trim() || signing}
              aria-label="Sign"
              title="Sign"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-emerald-500 text-white transition-colors hover:bg-emerald-600 disabled:cursor-default disabled:bg-neutral-200 disabled:text-neutral-400"
            >
              <ArrowRight size={14} aria-hidden />
            </button>
          </form>
          {signError && <span className="text-xs text-red-500">didn't go through, try again</span>}
        </div>
      )}

      <button
        type="button"
        onClick={toggleFire}
        disabled={fired && !canUnsend}
        aria-pressed={fired}
        aria-label={fired ? "Fire sent. Click to take it back" : "Send fire"}
        title={canUnsend ? "Thanks for the fire! Click to take it back" : fired ? "Thanks for the fire!" : "Send fire"}
        // A pill matching the name field: same height and grey; orange tint on hover and once sent.
        className={`ml-auto flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 ring-1 transition ${
          fired
            ? `bg-orange-50 text-orange-600 ring-orange-200 ${canUnsend ? "cursor-pointer hover:bg-orange-100" : "cursor-default"}`
            : "bg-neutral-100 ring-transparent hover:bg-orange-50 hover:text-orange-600 hover:ring-orange-200 cursor-pointer"
        }`}
      >
        {/* Outline until sent, filled once sent. Takes the pill's text color: grey, orange on hover. */}
        <Flame
          size={16}
          aria-hidden
          fill={fired ? "currentColor" : "none"}
          className={`shrink-0 ${pop ? "fire-pop" : ""}`}
          onAnimationEnd={() => setPop(false)}
        />
        {count != null && (
          <span className={`tabular-nums ${fired ? "text-orange-400" : "text-neutral-400"}`}>{count}</span>
        )}
      </button>
    </div>
  );
}
