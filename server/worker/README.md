# Brain Press company control on Cloudflare Workers

The same dashboard and the same approval gate as the PHP version in
[`../control`](../control), but running on Cloudflare instead of your own
hosting. One Worker serves both sides:

| Path | For |
| --- | --- |
| `/enroll`, `/heartbeat`, `/events`, `/command-done` | the desktop app |
| everything else | your dashboard in a browser |

**The app's contract is identical**, so moving across is only a change of
address in `control.config.json` — no new installer is needed if the app is
already managed.

## Why you might want this

Shared hosting is the weak link: it can return errors under load, and a host
can block the IP of an office whose app retries too often. Cloudflare's network
does neither, and it is free at this size.

- No domain and **no nameserver change** — the Worker gets its own address,
  `https://brainpress-control.<your-subdomain>.workers.dev`.
- Free plan: 100,000 requests a day. A team of ten, heartbeating every minute,
  uses roughly 15,000.
- D1 (the database) is free up to 5 GB and 5 million row reads a day.
- Your employees' real IPs are still recorded — Cloudflare passes them in
  `CF-Connecting-IP`, which this Worker reads.

## Setup (about 10 minutes, once)

You need [Node.js](https://nodejs.org) and a free Cloudflare account.

```bash
cd server/worker
npm install

# 1. Sign in to Cloudflare (opens a browser)
npx wrangler login

# 2. Create the database, then paste the id it prints into wrangler.toml
npx wrangler d1 create brainpress-control

# 3. Create the tables
npx wrangler d1 execute brainpress-control --remote --file schema.sql

# 4. Set the three secrets (each asks you to type a value)
npx wrangler secret put ENROLLMENT_KEY       # a long random string
npx wrangler secret put DASHBOARD_PASSWORD   # the password you will sign in with
npx wrangler secret put SESSION_SECRET       # another long random string

# 5. Publish
npx wrangler deploy
```

`wrangler deploy` prints the address, for example
`https://brainpress-control.yourname.workers.dev`. Open it, sign in with your
dashboard password, and you should see an empty list of computers.

Then point the app at it, in `control.config.json`:

```json
{
  "url": "https://brainpress-control.yourname.workers.dev",
  "enrollmentKey": "the same ENROLLMENT_KEY you set above"
}
```

If the app is already managed by the PHP dashboard, you can keep that one as a
spare while you try this:

```json
{
  "url": "https://brainpress-control.yourname.workers.dev",
  "fallbackUrls": ["https://yourdomain.com/brainpress/api.php"],
  "enrollmentKey": "..."
}
```

Note that the two backends keep **separate** databases: a computer enrolled on
one appears as a new computer on the other.

## Settings

In `wrangler.toml` under `[vars]`:

- `AUTO_APPROVE` — `"true"` (default) lets a new computer work at once; you
  still see it and can block it. `"false"` makes each one wait for your
  approval.

Secrets are set with `wrangler secret put` and never written into any file.

## Working on it

```bash
# Run it on your own machine, with a local database
npx wrangler d1 execute brainpress-control --local --file schema.sql
npx wrangler dev --local
```

## Notes

- Times are stored and shown in UTC.
- The dashboard session is a cookie signed with `SESSION_SECRET`, valid for 12
  hours, `HttpOnly` and `SameSite=Strict`.
- An event the app resends is stored only once (`device_id` + `event_uid` are
  unique together).
- As with the PHP version, this gate is enforced inside the app. Treat it as a
  strong deterrent and a complete audit trail for your own staff. The controls
  that matter against a determined outsider are on the cPanel side: set the
  accounts up yourself, give each person their own SSH key, and restrict SSH
  where you can.
