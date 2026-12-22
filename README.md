# One Chair

One seat, live for everyone. Node 20+, no packages to install.

## Run it on your computer

```bash
node server.js
```

Open http://localhost:3000 in two different browsers and fight yourself for the chair.

## Put it online

Use any host that runs a Dockerfile or a Node app **all the time**. It must be:

- **One instance only.** Two copies would mean two chairs.
- **Always on.** No "sleep when idle" plans, no serverless.
- **With a persistent disk** mounted at `/data`, or records reset on each deploy.

| Setting | Value |
|---|---|
| `PUBLIC_URL` | `https://yourdomain.com` (needed for link previews) |
| `CLIENT_IP_HEADER` | Railway: `x-real-ip`. Render: `cf-connecting-ip`. Fly.io: `fly-client-ip` |
| `DATA_DIR` | `/data` (already set in the Dockerfile) |
| `X_URL` | Your X profile link (optional) |
| `CONTRACT` | Leave empty until the coin exists, then paste the address and restart |

### Check this before launch

Open `/healthz` on the live site from your phone on mobile data. `yourAddress` must
match your phone's public IP (for IPv6, the first four groups). If it shows the host's
address instead, `CLIENT_IP_HEADER` is wrong, everyone counts as one visitor and
**the site stops at 60 people**. If you use Cloudflare for your domain, set the record to
"DNS only" (grey cloud), then check again.

## Launch day

1. Site live with `CONTRACT` empty. It says the coin is not live and other contracts are fake.
2. Create the coin on Pump.fun with this site as its link.
3. Set `CONTRACT`, restart, and check the address on the page against Pump.fun.
4. Post.

A restart ends the current sitting, but records stay.

## Rules (top of `app.js`)

`protectMs` is the 10 seconds of safety. `cooldownMs` is the wait before sitting again.
`sitsPerMinute` and `maxPerIp` limit each network address. If you change the 10 seconds,
change the house rules in `public/index.html` too.

## Tests

```bash
npm test
```

```bash
npm run load
```
