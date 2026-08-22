import { describe, expect, it } from "vitest";
import { normalizeTelegramUpdate } from "../src";

describe("Telegram connector", () => {
  it("normalizes an allowlisted DM with stable update identity", () => {
    const event = normalizeTelegramUpdate(
      {
        update_id: 700,
        message: {
          message_id: 12,
          from: { id: 42, first_name: "Ada", username: "ada" },
          chat: { id: 99, type: "private" },
          text: "hello helper",
        },
      },
      { allowed_user_ids: "42" },
    );
    expect(event).toMatchObject({
      eventKey: "update:700",
      conversationId: "99",
      user: "@ada",
      content: "hello helper",
      meta: { chat_id: "99", message_id: "12" },
    });
  });

  it("enforces group mentions and records attachment presence", () => {
    const config = {
      allowed_chat_ids: "-1001",
      group_require_mention: "true",
    };
    expect(
      normalizeTelegramUpdate(
        {
          update_id: 1,
          message: {
            message_id: 2,
            chat: { id: -1001, type: "supergroup" },
            text: "no mention",
          },
        },
        config,
      ),
    ).toBeNull();
    expect(
      normalizeTelegramUpdate(
        {
          update_id: 2,
          message: {
            message_id: 3,
            message_thread_id: 7,
            chat: { id: -1001, type: "supergroup" },
            text: "@bot see image",
            entities: [{ type: "mention" }],
            photo: [{}],
          },
        },
        config,
      ),
    ).toMatchObject({
      conversationId: "-1001:7",
      content: "@bot see image\n\n[Telegram attachment: photo]",
    });
  });
});
