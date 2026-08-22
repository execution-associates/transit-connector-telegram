# Transit Connector: Telegram

Build-time Telegram adapter for Transit. Receives Bot API webhooks, enforces user/chat allowlists, commits each update before returning 2xx, and posts chunked replies to the original chat or topic.

## Configuration

- `bot_token` — BotFather token; secret.
- `webhook_secret` — secret sent in `X-Telegram-Bot-Api-Secret-Token`; secret.
- `allowed_user_ids` / `allowed_chat_ids` — comma-separated allowlists; at least one is required.
- `group_require_mention` — require a Telegram mention entity outside private chats.
- `instructions` — optional text appended to `read_message` results.

Create the integration in Transit, then register its URL:

```bash
curl -X POST "https://api.telegram.org/bot$TOKEN/setWebhook" \
  -d "url=https://transit.orangecountyai.com/hooks/telegram/<integration_id>" \
  -d "secret_token=$WEBHOOK_SECRET"
```

Replies are split at 4,096 UTF-16 code units without breaking a surrogate pair. Partial progress is durable, so a retry resumes at the first unposted chunk.

```bash
bun install
bun run typecheck
bun run test
```

MIT licensed.
