import {
  CONNECTOR_API,
  chunkUtf16,
  hmacSign,
  hmacVerify,
  type Connector,
  type ConnectorCtx,
  type ConnectorEvent,
  type ReplyRequest,
} from "transit-connector-kit";

type TelegramUser = {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
};

type TelegramChat = {
  id: number;
  type: string;
  title?: string;
};

type TelegramMessage = {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  entities?: Array<{ type: string }>;
  photo?: unknown[];
  document?: unknown;
  video?: unknown;
  audio?: unknown;
  voice?: unknown;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
};

function csvSet(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

function enabled(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

async function secretMatches(actual: string, expected: string): Promise<boolean> {
  if (!actual || !expected) return false;
  const signature = await hmacSign(expected, "telegram-webhook-secret");
  return hmacVerify(actual, "telegram-webhook-secret", signature);
}

// The reason rides back to the caller so the integration record can say WHY a
// message never reached the agent. An allowlist or a mention rule discarding
// every update is otherwise indistinguishable from a dead bridge, which is
// exactly how it was read on 2026-09-03.
type Ignored = { ignored: "unsupported_update" | "not_allowlisted" | "group_mention_required" };

function normalize(
  update: TelegramUpdate,
  config: Record<string, string>,
): ConnectorEvent | Ignored {
  const message = update.message ?? update.edited_message;
  if (!message || !Number.isInteger(update.update_id)) return { ignored: "unsupported_update" };
  const users = csvSet(config.allowed_user_ids);
  const chats = csvSet(config.allowed_chat_ids);
  if (users.size === 0 && chats.size === 0) {
    throw new Error("allowed_user_ids or allowed_chat_ids is required");
  }
  const userID = message.from ? String(message.from.id) : "";
  const chatID = String(message.chat.id);
  // Either side admits the message: an allowlisted chat lets everyone in it
  // through, and an allowlisted user is reachable from anywhere.
  if (!users.has(userID) && !chats.has(chatID)) return { ignored: "not_allowlisted" };
  if (
    message.chat.type !== "private" &&
    enabled(config.group_require_mention) &&
    !message.entities?.some((entity) => entity.type === "mention")
  ) {
    return { ignored: "group_mention_required" };
  }

  let content = message.text ?? message.caption ?? "";
  const attachments = [
    message.photo?.length ? "photo" : "",
    message.document ? "document" : "",
    message.video ? "video" : "",
    message.audio ? "audio" : "",
    message.voice ? "voice" : "",
  ].filter(Boolean);
  if (attachments.length > 0) {
    content += `${content ? "\n\n" : ""}[Telegram attachment: ${attachments.join(", ")}]`;
  }
  if (!content) content = "(empty Telegram message)";

  const thread = message.message_thread_id;
  const user = message.from
    ? message.from.username
      ? `@${message.from.username}`
      : [message.from.first_name, message.from.last_name].filter(Boolean).join(" ") || userID
    : "unknown";
  return {
    eventKey: `update:${update.update_id}`,
    conversationId: thread ? `${chatID}:${thread}` : chatID,
    user,
    trigger: update.edited_message ? "edited" : "message",
    content,
    meta: {
      chat_id: chatID,
      message_id: String(message.message_id),
      chat_type: message.chat.type,
      ...(thread ? { thread_id: String(thread) } : {}),
    },
  };
}

async function webhook(ctx: ConnectorCtx, request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!(await secretMatches(supplied, ctx.config.webhook_secret ?? ""))) {
    return new Response("Forbidden", { status: 403 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  let outcome: ConnectorEvent | Ignored;
  try {
    outcome = normalize(update, ctx.config);
  } catch (error) {
    ctx.setStatus({
      state: "error",
      detail: error instanceof Error ? error.message : String(error),
    });
    return new Response("Connector misconfigured", { status: 500 });
  }
  if ("ignored" in outcome) {
    return Response.json({ status: "ignored", reason: outcome.ignored });
  }
  const event = outcome;
  const result = await ctx.ingest(event);
  ctx.setStatus({ state: "webhook" });
  return Response.json({ status: result.status });
}

async function postReply(ctx: ConnectorCtx, request: ReplyRequest): Promise<void> {
  const chatID = request.event.meta?.chat_id;
  if (!chatID) throw new Error("Telegram event has no chat_id");
  const chunks = chunkUtf16(request.message, 4096);
  if (chunks.length === 0) throw new Error("Telegram reply is empty");
  const progressKey = `reply:${request.deliveryId}:chunks`;
  let posted = (await ctx.storage.get<number>(progressKey)) ?? 0;
  for (; posted < chunks.length; posted += 1) {
    const response = await ctx.fetch(
      `https://api.telegram.org/bot${ctx.config.bot_token}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatID,
          text: chunks[posted],
          ...(request.event.meta?.thread_id
            ? { message_thread_id: request.event.meta.thread_id }
            : {}),
        }),
      },
    );
    const body = (await response.json()) as { ok?: boolean; description?: string };
    if (!response.ok || !body.ok) {
      throw new Error(body.description || `Telegram sendMessage failed (${response.status})`);
    }
    await ctx.storage.put(progressKey, posted + 1);
  }
  await ctx.storage.delete(progressKey);
}

const telegram = {
  api: CONNECTOR_API,
  name: "telegram",
  mode: "webhook",
  configFields: [
    { key: "bot_token", label: "Bot token", secret: true, required: true },
    { key: "webhook_secret", label: "Webhook secret", secret: true, required: true },
    { key: "allowed_user_ids", label: "Allowed user IDs", placeholder: "42, 84" },
    { key: "allowed_chat_ids", label: "Allowed chat IDs", placeholder: "-100123" },
    { key: "group_require_mention", label: "Require group mention" },
    { key: "instructions", label: "Agent instructions" },
  ],
  webhook,
  postReply,
} satisfies Connector;

export { normalize as normalizeTelegramUpdate };
export default telegram;
