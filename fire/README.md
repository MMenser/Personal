# Fire counter

The 🔥 "send fire" button and "sign your name" field on the site, just under the
header. They're independent: visitors can do either or both. Each browser can have
one signature and one fire out at a time; clicking the fire again takes it back, and
the × on the signature removes it (remembered in `localStorage`). The site shows how much fire has been sent.
Everything else stays on the Pi.

```
browser ──▶ Cloudflare ──tunnel──▶ nginx (/fire, /fire/sign) ──▶ node fire counter on 127.0.0.1:8789
                                                                   ├─ data/fire.json        {"count", "receipts", "signatures"}
                                                                   └─ data/fire-log.jsonl   one line per fire / signature
```

| Request | Response |
|---|---|
| `GET /fire` | `200 {"count":N}` |
| `POST /fire` | `200 {"count":N,"receipt":"..."}`, or `429 {"count":N}` once an IP has `MAX_PER_IP` fires out in 24h |
| `DELETE /fire` with JSON `{"receipt":"..."}` | `200 {"count":N}`: that fire is taken back and the IP gets the send back. `404 {"count":N}` if the receipt isn't active (unknown or already taken back), `400` if it's missing |
| `POST /fire/sign` with JSON `{"name":"..."}` | `200 {"ok":true,"receipt":"..."}`; `400` if the name is empty or over 32 characters, `413` if the body is over 1 KB, `429` once an IP has `MAX_PER_IP` signatures out in 24h |
| `DELETE /fire/sign` with JSON `{"receipt":"..."}` | `200 {"ok":true}`: that signature is removed and the IP gets it back. `404` if the receipt isn't active, `400` if it's missing |
| Any `POST` or `DELETE` with an `Origin` not in `ALLOWED_ORIGINS` | `403` |
| `GET /health` (not routed publicly) | `200 {"ok":true}` |

The per-IP cap is loose on purpose: a dorm or campus network can put many people
behind one IP.

## Taking fire back and removing signatures

Each fire and each signature gets a random receipt, returned only to the browser
that made it and kept in its `localStorage`. Undoing requires that receipt, so
nobody can lower the count or remove someone else's name. `data/fire.json` keeps
SHA-256 hashes of the active receipts, never the receipts themselves. Fires and
signatures made before receipts existed can't be undone.

## The guestbook

The current signatures are in `data/fire.json` under `signatures`, oldest first:

```
node -e "for (const s of require('./data/fire.json').signatures) console.log(s.at, s.name)"
```

Signatures made before this list existed are only in the log.

## The log

Every accepted fire, take-back, and signature is one line in `data/fire-log.jsonl`:

```
{"at":"2026-12-11T06:50:00.361Z","action":"fire","ip":"203.0.113.7"}
{"at":"2026-12-11T06:50:41.920Z","action":"unsend","ip":"203.0.113.7"}
{"at":"2026-12-11T06:51:12.004Z","action":"sign","ip":"203.0.113.7","name":"Ada Lovelace"}
{"at":"2026-12-11T06:52:30.118Z","action":"unsign","ip":"203.0.113.7","name":"Ada Lovelace"}
```

The log is history: a removed signature keeps its `sign` line and gains an `unsign` one.

The IP is the visitor's real address (Cloudflare's `CF-Connecting-IP`). Rejected
requests aren't logged. On the Pi:

```
cat data/fire-log.jsonl                         # everything
grep '"action":"sign"' data/fire-log.jsonl      # every signature ever made
```

IP addresses and names count as personal data in some places (GDPR, for one).
The file is only readable by you (mode 600) and never served; delete old
lines now and then if you don't need them.

The fire button only shows on the Pi build. The Netlify copy has no `/fire` backend.

## Local development

```
npm run fire:server   # counter on 127.0.0.1:8789, stored in data/
npm run dev           # site on http://127.0.0.1:5180, proxies /fire to the counter
```

## Setup on the Pi

1. Run it under systemd (edit `User`, `WorkingDirectory` and `DATA_FILE` in
   `deploy/fire.service` first if they differ):
   ```
   sudo cp fire/deploy/fire.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now fire
   curl -s localhost:8789/fire
   ```
2. In the site's nginx `server` block, add:
   ```nginx
   location = /fire {
       proxy_pass http://127.0.0.1:8789;
   }
   location = /fire/sign {
       proxy_pass http://127.0.0.1:8789;
   }
   ```
   then `sudo nginx -t && sudo systemctl reload nginx`.

To change the count by hand, stop the service, edit `data/fire.json`, and start it again.

## Environment variables

| Variable          | Default                                     | Purpose                                         |
|-------------------|---------------------------------------------|-------------------------------------------------|
| `HOST`            | `127.0.0.1`                                 | Interface to bind                               |
| `PORT`            | `8789`                                      | Port to bind                                    |
| `DATA_FILE`       | `data/fire.json`                            | Where the count is stored                       |
| `LOG_FILE`        | `fire-log.jsonl` next to `DATA_FILE`        | Log of fires and signatures, with IPs           |
| `MAX_PER_IP`      | `3`                                         | Per IP per 24 hours: fires out at once, and signatures out at once |
| `ALLOWED_ORIGINS` | masonmenser.com, www, and local dev origins | Comma-separated `Origin` allowlist              |
