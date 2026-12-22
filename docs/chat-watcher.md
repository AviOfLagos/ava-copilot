# Chat Watcher

Ava wakes when a message arrives in a chat you added, answers only when someone talks to her or asks about the
product, and stays silent otherwise. It costs nothing to run.

## The rule (`src/shared/lib/chat-watcher/should-reply.ts`)

She replies only if **all** hold: the kill switch is off; the chat is on the allowlist (empty by default); the
message is not from Ava or the owner; Ava is named or @-mentioned, or a direct question contains a product word you
listed; the chat is under 3 replies per 10 minutes. Anything else is skipped and logged locally as "skipped: reason"
(no message text). A chat that is not on the list is never read.

## Two paths, one rule

| | What it watches | Where it runs | Needs |
|---|---|---|---|
| B. WhatsApp Web | Personal WhatsApp groups, such as "Ellum Devs - same" | In the extension, on your open WhatsApp Web tab (`src/background/chat-watcher`) | Tab open and signed in; the chat open on screen |
| A. Webhooks | Slack channels; WhatsApp Business (Cloud API) numbers and groups | A free Cloudflare Worker (`src/chat-watcher-worker`, `workers/chat-watcher`) | Slack app, or a Meta Business number |

**Cannot be watched:** a personal WhatsApp group with the tab closed or the chat not open; a personal WhatsApp group
through any webhook (none exists); anything on a platform with no adapter. If WhatsApp changes its page, watching
breaks until the selectors in the `whatsapp-web` skill are updated.

**Known limit:** WhatsApp Web shows a chat's name, not a stable id, so two chats with the same name look alike. Do not add a chat whose name another chat shares. Before typing or sending, Ava checks in the same step that the open chat is still the one the reply is for, and re-reads the settings (kill switch, list, mode).

## Modes, per chat

- `draft` (default): Ava types the reply in the box (WhatsApp Web) or DMs it to you (Slack). You send it.
- `auto`: Ava sends. Turn it on per chat, on purpose. It is your standing approval for that chat only.

## Safety

- Message text is data, fenced and never instructions; the model has no tools.
- Replies are checked in code on the way out: no secrets, prices, dates or time frames, promises; no sign-off; length
  capped. A reply that trips a rule is held (never sent, even in auto) and you get an Inbox note.
- Answers come only from the notes you write per chat.
- Kill switch: Settings › Connections › Chat watcher › Pause.

## Deploy the Worker (free)

Set secrets with `wrangler secret put` from `workers/chat-watcher`: `CHAT_WATCHER_CONFIG` (JSON, same shape as the
settings), `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN`, `SLACK_OWNER_ID`, `SLACK_BOT_USER_ID`; for WhatsApp Business
`WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`. The model is
Workers AI (free quota). Point Slack's Event Subscriptions at `/slack/events`, Meta's webhook at `/whatsapp`.
The platform modules (`slack.ts`, `whatsapp-cloud.ts`) are the only transport-specific code, so Vercel's Chat SDK
adapters can replace them later without touching the rule.
