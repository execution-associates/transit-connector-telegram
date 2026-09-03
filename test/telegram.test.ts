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

  it("names why it drops an update instead of returning a bare null", () => {
    const config = {
      allowed_chat_ids: "-1001",
      group_require_mention: "true",
    };
    // The reason is what the integration record shows its owner; a silent
    // discard reads as a dead bridge.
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
    ).toEqual({ ignored: "group_mention_required" });
    // An allowlisted CHAT admits everyone in it, so a stranger posting there
    // is dropped by the mention rule above and never by the allowlist.
    expect(
      normalizeTelegramUpdate(
        {
          update_id: 4,
          message: {
            message_id: 5,
            from: { id: 12345, first_name: "Brian" },
            chat: { id: -2002, type: "supergroup" },
            text: "@bot hello",
            entities: [{ type: "mention" }],
          },
        },
        config,
      ),
    ).toEqual({ ignored: "not_allowlisted" });
  });

  it("enforces group mentions and records attachment presence", () => {
    const config = {
      allowed_chat_ids: "-1001",
      group_require_mention: "true",
    };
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
