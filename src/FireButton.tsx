import React, { useEffect, useState } from "react";
import { ArrowRight, PenLine } from "lucide-react";
import { siteOrigin } from "./siteOrigin";

// "Sign your name" field and 🔥 "send fire" button, backed by fire/server.mjs.
// The two are independent, and each is allowed once per browser: localStorage
// remembers what was done so it stays done on the next visit.
const FIRE_KEY = "fire-sent";
const SIGNED_KEY = "fire-signed-name";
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
  const [fired, setFired] = useState(() => read(FIRE_KEY) === "1");
  const [pop, setPop] = useState(false);
  const [name, setName] = useState("");
  const [signedAs, setSignedAs] = useState(() => read(SIGNED_KEY));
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

  const sendFire = async () => {
    if (fired) return;
    // Show it right away, then settle on the server's number.
    setFired(true);
    write(FIRE_KEY, "1");
    setPop(true);
    setCount(c => (c == null ? c : c + 1));
    try {
      const res = await fetch("/fire", { method: "POST" });
      const data = await res.json().catch(() => null);
      // 429 means this network already sent its share today; it still counts as sent here.
      if (!res.ok && res.status !== 429) throw new Error(`HTTP ${res.status}`);
      if (typeof data?.count === "number") setCount(data.count);
    } catch {
      // Didn't reach the server: undo so they can try again.
      setFired(false);
      write(FIRE_KEY, null);
      setCount(c => (c == null ? c : c - 1));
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
      // 429: this network already signed its share today; treat it as signed here.
      if (!res.ok && res.status !== 429) throw new Error(`HTTP ${res.status}`);
      setSignedAs(trimmed);
      write(SIGNED_KEY, trimmed);
    } catch {
      setSignError(true);
    } finally {
      setSigning(false);
    }
  };

  return (
    // Centered; gap-x-10 keeps sign and fire apart. On narrow screens they stack, each centered.
    <div className="flex flex-wrap items-center justify-center gap-x-15 gap-y-3 text-sm text-neutral-500">
      {signedAs ? (
        <span className="flex h-8 max-w-full items-center gap-2 rounded-full bg-neutral-100 px-3">
          <PenLine size={14} aria-hidden className="shrink-0 text-neutral-400" />
          <span className="truncate">
            signed as <span className="font-medium text-neutral-700">{signedAs}</span>
          </span>
        </span>
      ) : (
        // A rounded "pill" with a pen icon and a round arrow button inside. It's only as wide
        // as its text: the placeholder, or the name once it's longer.
        <div className="flex max-w-full flex-col items-center gap-1">
          <form
            onSubmit={sign}
            className={`flex max-w-full items-center gap-2 rounded-full py-1 pl-3 pr-1 ring-1 transition ${
              signError
                ? "bg-white ring-red-300"
                : "bg-neutral-100 ring-transparent hover:bg-neutral-200/70 focus-within:bg-white focus-within:ring-neutral-300"
            }`}
          >
            <PenLine size={14} aria-hidden className="shrink-0 text-neutral-400" />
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
            {/* Light grey until there's a name, then dark; orange on hover to match the fire. */}
            <button
              type="submit"
              disabled={!name.trim() || signing}
              aria-label="Sign"
              title="Sign"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-neutral-800 text-white transition-colors hover:bg-orange-600 disabled:cursor-default disabled:bg-neutral-200 disabled:text-neutral-400"
            >
              <ArrowRight size={14} aria-hidden />
            </button>
          </form>
          {signError && <span className="text-xs text-red-500">didn't go through, try again</span>}
        </div>
      )}

      <button
        type="button"
        onClick={sendFire}
        disabled={fired}
        aria-pressed={fired}
        aria-label={fired ? "You sent fire" : "Send fire"}
        title={fired ? "Thanks for the fire!" : "Send fire"}
        // A pill matching the name field: same height, grey, and hover shade. Warm orange once sent.
        className={`group flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 ring-1 transition ${
          fired
            ? "bg-orange-50 text-orange-600 ring-orange-200 cursor-default"
            : "bg-neutral-100 ring-transparent hover:bg-neutral-200/70 hover:text-orange-600 cursor-pointer"
        }`}
      >
        {/* Grey until sent; full color on hover and once sent. */}
        <span
          aria-hidden
          className={`inline-block text-base leading-none transition-[filter,opacity] ${
            fired ? "" : "grayscale opacity-60 group-hover:grayscale-0 group-hover:opacity-100"
          } ${pop ? "fire-pop" : ""}`}
          onAnimationEnd={() => setPop(false)}
        >
          🔥
        </span>
        {fired ? "fire sent" : "send fire"}
        {count != null && (
          <span className={`tabular-nums ${fired ? "text-orange-400" : "text-neutral-400"}`}>{count}</span>
        )}
      </button>
    </div>
  );
}
