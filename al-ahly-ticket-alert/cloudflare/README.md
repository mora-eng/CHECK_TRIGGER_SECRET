# Cloudflare Worker: device-off Al Ahly alerts

Use this when you want matching match events to trigger **without keeping your laptop, terminal, `npm start`, or any other local process running**.

The local `alert.mjs` app remains available. This Cloudflare version uses the same Tazkarti public JSON, Al Ahly matching, event keys, Telegram rendering, and deduplication concepts, but stores state in **Cloudflare KV** instead of local `state.json`.

## Requirements

- Cloudflare account
- Node.js 24+ to run `npx wrangler`
- Telegram bot token + chat id from `@BotFather` + `npm run telegram-chat-id` or equivalent
- Cloudflare KV namespace
- Ability to deploy to your Cloudflare Workers account

**No Meta WhatsApp, CallMeBot, email, booking, payment, or local device is used.**

## What runs

```text
Cloudflare Cron daily at 10:00 Africa/Cairo
  → fetch Tazkarti matches
  → filter Al Ahly matches
  → find event keys not in KV
  → send Telegram message(s)
  → checkpoint successfully accepted events in KV
```

Source:
```text
https://tazkarti.com/data/matches-list-json.json
```

Match page:
```text
https://tazkarti.com/#/matches
```

## Deploy

```powershell
cd C:\Users\omara\al-ahly-ticket-alert
npx wrangler login
npx wrangler kv namespace create MATCHES_KV --config cloudflare/wrangler.toml
```

Copy the returned namespace `id` into `cloudflare/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "MATCHES_KV"
id = "paste_namespace_id_here"
```

Set secrets. Do **not** put secrets in `wrangler.toml`, `.env`, chat, tests, logs, or commits:

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN --config cloudflare/wrangler.toml
npx wrangler secret put TELEGRAM_CHAT_ID --config cloudflare/wrangler.toml
```

Deploy:

```powershell
npx wrangler deploy --config cloudflare/wrangler.toml
```

The included `cloudflare/wrangler.toml` schedule is:

```toml
[triggers]
crons = ["0 8 * * *"]
```

This asks Cloudflare to run **daily at 10:00 Africa/Cairo during Egypt standard time (UTC+2)**. Cloudflare Cron Triggers use **UTC**, so `0 8 * * *` means `08:00 UTC`. If Egypt DST (UTC+3) is active, use `0 7 * * *`. Confirm your intended timezone. Check current Cloudflare Cron Trigger limits/pricing; scheduled workflows can be delayed.

### GitHub Actions fallback when native Cloudflare Cron Triggers do not fire

Some Cloudflare Free accounts have schedule registration but no scheduled dispatch. This project includes an authenticated fallback:

```text
.github/workflows/trigger-al-ahly-alert.yml
```

It calls:

```http
GET /check
Authorization: Bearer <CHECK_TRIGGER_SECRET>
```

on:

```text
https://al-ahly-ticket-alert.omar-ahly-ticket-alert.workers.dev/check
```

Set **GitHub repository secret** `CHECK_TRIGGER_SECRET` to the same secret as Cloudflare secret `CHECK_TRIGGER_SECRET`.  
Create a GitHub repo, push this project, enable the workflow, and use **Run workflow** once before relying on schedule.

```text
Schedule: 0 8 * * * + workflow_dispatch
```

GitHub scheduled workflows can be delayed. `0 8 * * *` targets **10:00 Africa/Cairo during Egypt standard time (UTC+2)** because GitHub cron uses UTC; use `0 7 * * *` if Egypt DST (UTC+3) is active. KV `notifiedKeys` prevents duplicate Telegram messages if Cloudflare native Cron and GitHub Actions both trigger.  
The `CHECK_TRIGGER_SECRET` protects `/check`; without it the route returns `404`, and with a wrong secret it returns `401`. It does not expose Telegram secrets.

## First run

By default, first run builds a baseline from matching matches already listed and does not send them.

To include matching matches already listed, set a Worker variable:

```toml
SEND_EXISTING_ON_START = "true"
```

or set `SEND_EXISTING_ON_START=true` in your Cloudflare environment. After first run, set it back to `false` if you only want new events.

`SEND_EXISTING_ON_START=true` does not reset existing KV `notifiedKeys`. If currently listed matching match keys are already in KV, remove only the intended keys or use a separate KV namespace / intentionally rebuild baseline. Rebuilding can cause already-notified matches to be sent again.

## Optional variables

```toml
MATCHES_URL = "https://tazkarti.com/data/matches-list-json.json"
TELEGRAM_API_URL = "https://api.telegram.org"
TEAM_PATTERNS = "Al Ahly FC,Al Ahly,Al-Ahly,الأهلي,النادي الأهلي,الاهلي,الاهلى"
```

## Event keys / deduplication

Match event key format:

```text
<matchId>:<eventType>
```

Examples:

```text
2709:booking-open
2717:booking-open
1234:listed
```

Event types currently used:
- `booking-open` when Tazkarti `matchStatus=1`
- `listed` otherwise

Successfully accepted Telegram events are checkpointed after every message. If a later message fails, earlier accepted events remain checkpointed; failed events can retry next run. A failed event is not checkpointed. If Telegram accepted a message but response/checkpoint writing failed, redelivery can occur; simple KV read-modify-write is not a strict transaction. If absolute concurrency protection is required, use a **Durable Object** or transactional database (for example D1) instead of KV.

## Tests

```powershell
npm test
```

Cloudflare tests use in-memory KV + fake `fetch` + fake Telegram sender. They do not require Cloudflare credentials and do not send real messages.

## Local `npm start` vs Cloudflare

Local:
```powershell
npm start
```
requires your personal device to stay on and process to keep running.

Cloudflare:
```powershell
npx wrangler deploy --config cloudflare/wrangler.toml
```
moves polling to a cloud scheduled Worker; your personal device can be closed.

**Timing:** you get alerted on the next scheduled check after Tazkarti publishes a matching match. There is no official Tazkarti webhook in this implementation. Speed depends on Tazkarti update time, cron schedule, provider delivery, Cloudflare scheduling, and infrastructure availability. Nothing can guarantee literally the same second without an official source webhook or faster reliable schedule.
