# Al Ahly Tazkarti Telegram Alerts

Fast, simple notifications when a new **Al Ahly** match appears on Tazkarti.

**Want it to work while your laptop and terminal are closed?** Use the cloud version:
[Cloudflare Worker + Cron + KV + Telegram](cloudflare/README.md).  
It removes the need for `npm start`; it still checks periodically and cannot guarantee literally the same second.

- Source checked: `https://tazkarti.com/data/matches-list-json.json`
- Match page opened in notifications: `https://tazkarti.com/#/matches`
- Matching names: English/Arabic variants including `Al Ahly FC`, `الأهلي`, `النادي الأهلي`
- Sends to **Telegram** using the official **Telegram Bot API**
- **No email, WhatsApp registration, Meta Business, approved templates, CallMeBot, booking, purchase, payment, CAPTCHA bypass, rate-limit bypass, or automated account action.**
- Only sends a notification. You open Tazkarti and book manually.

## Why Telegram instead of CallMeBot / WhatsApp

- Create a bot in about a minute
- No phone-number registration with CallMeBot
- No approved message templates
- No CallMeBot `APIKey invalid`, `bot full`, `dead bot`, or temporary `503`
- Simple official `sendMessage` request
- Fast delivery, including Arabic and links
- Only two secrets: `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`

If the message must go to **WhatsApp specifically**, Telegram cannot satisfy that. Use **official WhatsApp Cloud API** or a trusted WhatsApp provider instead. CallMeBot can work for personal use but has registration, bot availability, response-format, quota, and reliability issues.

## Setup

```powershell
cd C:\Users\omara\al-ahly-ticket-alert
```

### 1) Create a Telegram bot

1. Open Telegram on your phone.
2. Find **@BotFather**.
3. Send:

```text
/newbot
```

4. Choose a bot name and username. Bot usernames normally end in `bot`.
5. BotFather gives a token like:

```text
123456789:AA...your_token...
```

Put it in private `.env`:

```powershell
notepad C:\Users\omara\al-ahly-ticket-alert\.env
```

```env
TELEGRAM_BOT_TOKEN=...
```

**Do not paste tokens into chat, source files, tests, logs, screenshots, or commits.**

### 2) Get your `TELEGRAM_CHAT_ID`

1. Open your new bot in Telegram.
2. Press **Start**.
3. Send any message, e.g. `hello`.
4. Run:

```powershell
npm run telegram-chat-id
```

5. Copy your `id` into:

```env
TELEGRAM_CHAT_ID=123456789
```

If no chats appear:

- make sure you messaged **your new bot**, not BotFather
- press **Start** or send `/start`
- send another message
- run `npm run telegram-chat-id` again

### 3) Test

```powershell
npm run test-telegram
```

You should receive a test message on Telegram.  
No match check, booking, payment, or purchase is triggered.

## `.env`

```env
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_ID=...
CHECK_INTERVAL_SECONDS=30
TELEGRAM_API_URL=
```

`TELEGRAM_API_URL` is optional and blank by default. Leave it blank unless you intentionally use a Telegram API proxy; default is `https://api.telegram.org`.

If `.env` does not exist:

```powershell
Copy-Item .env.example .env
notepad .env
```

## Run

```powershell
npm start
```

The app checks immediately, then every `CHECK_INTERVAL_SECONDS`. Minimum accepted interval: **30 seconds**.  
Keep your personal device on and this process running. Stop with `Ctrl+C`. Restart after changing `.env`.

If `npm start` or another process is already running, press `Ctrl+C` first.

## Checks / dry runs

```powershell
npm test
npm run print-current
npm run check-once-dry-run
npm run check-once
npm run check-once -- --send-existing
```

- `print-current`: list currently listed Al Ahly matches, no message
- `check-once-dry-run`: show what would be sent, no message, no state write
- `check-once`: one check; first run seeds baseline unless `--send-existing`
- `check-once --send-existing`: include matching matches already listed
- `test-telegram`: send a test message only
- `test-whatsapp`: alias that runs the same **Telegram** test command for convenience; it does not send WhatsApp

### First run / existing matches

By default, first run saves currently matching matches as baseline and does **not** notify them.  
It notifies when a matching match is later added or when a previously listed match's event changes.

To send matching matches already listed:

```powershell
npm run check-once -- --send-existing
```

or:

```env
SEND_EXISTING_ON_START=true
```

If `state.json` already contains baseline keys, `--send-existing` does not resend events already recorded in `notifiedKeys`. Stop the app, inspect `state.json`, and move it aside only if you intentionally want to rebuild the baseline; this can cause old matching matches to be sent again.

## Notification contents

Available fields are included when Tazkarti provides them:

- teams
- tournament
- kickoff time
- gates-open time
- stadium/city
- match number/ID
- current `matchStatus`
- link to Tazkarti match tickets
- reminder to check ticket availability and book manually

## Timing / reliability

This cannot guarantee literally the same second. Alerts happen after:

1. Tazkarti updates its public JSON
2. this app checks on its interval
3. Telegram accepts and delivers your message

A lower check interval increases website and message load; it does not create a guarantee. Keep checks reasonable. Review Tazkarti and Telegram terms. Check failures are printed, but `npm start` keeps checking. A failed notification remains eligible for retry because its event key is checkpointed only after Telegram accepts it.

### What `matching=2 new=0 sent=0` means

Matches are currently listed, but no **new event keys** were sent. On first run, currently listed matching matches are baseline; already-seen match IDs are not repeated. `npm run test-telegram` tests Telegram separately.

## Optional Windows startup

Use Windows Task Scheduler to run at logon, or a process manager you trust:

```powershell
node C:\Users\omara\al-ahly-ticket-alert\alert.mjs
```

App reads `.env` from `C:\Users\omara\al-ahly-ticket-alert`.  
No npm packages required. Node.js 24+ includes `fetch`, JSON, HTTP requests, and filesystem APIs.

## Troubleshooting

- `Missing required environment variable`: check `.env` names and project folder.
- `TELEGRAM_BOT_TOKEN`: copy token from BotFather; don't include `bot` prefix; don't add spaces.
- `TELEGRAM_CHAT_ID`: run `npm run telegram-chat-id` after sending your bot `/start` + a message.
- `chat not found`: open your bot, start it, verify `TELEGRAM_CHAT_ID`, check bot username.
- `Unauthorized`: wrong/revoked token; create a new token in BotFather if needed.
- `bot was blocked`: unblock your bot in Telegram.
- No matching matches: run `npm run print-current`; availability changes on Tazkarti.
- `State file ... could not be read`: fix JSON or intentionally move aside `state.json`.
- Check `state.json`, `.env`, `.gitignore`, `alert.mjs`, `package.json`, and current folder `C:\Users\omara\al-ahly-ticket-alert`.
