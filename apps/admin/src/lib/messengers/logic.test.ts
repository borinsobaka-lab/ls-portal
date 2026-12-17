import { describe, expect, test } from "bun:test";
import {
  botLink,
  escapeHtml,
  looksLikeEmail,
  maxUpdateKey,
  notificationHtml,
  parseCallback,
  parseCode,
  parseCommand,
  parseMaxUpdate,
  parseTelegramUpdate,
  portalLink,
  telegramUpdateKey,
} from "./logic";

const tgFrom = { id: 42, is_bot: false, first_name: "Борис", last_name: "Ким", username: "boris" };
const tgChat = { id: 42, type: "private" };

describe("Telegram", () => {
  test("текст", () => {
    const e = parseTelegramUpdate({
      update_id: 7,
      message: { message_id: 10, from: tgFrom, chat: tgChat, text: "Привет" },
    });
    expect(e).toEqual({
      type: "message",
      extUser: "42",
      extChat: "42",
      name: "Борис Ким",
      username: "boris",
      messageId: "10",
      text: "Привет",
    });
    expect(telegramUpdateKey({ update_id: 7 })).toBe("u7");
    expect(telegramUpdateKey({})).toBeNull();
  });

  test("/start с токеном и без", () => {
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, from: tgFrom, chat: tgChat, text: "/start labc" },
      }),
    ).toMatchObject({ type: "start", payload: "labc" });
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, from: tgFrom, chat: tgChat, text: "/start@lfp_bot" },
      }),
    ).toMatchObject({ type: "start", payload: null });
  });

  test("группы и боты не обрабатываются; кнопка", () => {
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, from: tgFrom, chat: { id: -5, type: "group" }, text: "x" },
      }).type,
    ).toBe("ignore");
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, from: { ...tgFrom, is_bot: true }, chat: tgChat, text: "x" },
      }).type,
    ).toBe("ignore");
    expect(
      parseTelegramUpdate({
        callback_query: { id: "c1", from: tgFrom, data: "login:email", message: { chat: tgChat } },
      }),
    ).toMatchObject({ type: "callback", callbackId: "c1", data: "login:email", extChat: "42" });
  });
});

describe("MAX", () => {
  const sender = { user_id: 77, first_name: "Борис", last_name: "Ким", username: "bk" };
  const recipient = { chat_id: 900, chat_type: "dialog" };

  test("текст, запуск, кнопка, группы", () => {
    expect(
      parseMaxUpdate({
        update_type: "message_created",
        timestamp: 1,
        message: { sender, recipient, body: { mid: "mid.1", text: "a@b.ru" } },
      }),
    ).toMatchObject({ type: "message", extUser: "77", extChat: "900", text: "a@b.ru" });
    expect(
      maxUpdateKey({
        update_type: "message_created",
        timestamp: 1,
        message: { body: { mid: "mid.1" } },
      }),
    ).toBe("message_created:1:mid.1");
    expect(
      parseMaxUpdate({ update_type: "bot_started", chat_id: 900, user: sender, payload: "ltok" }),
    ).toMatchObject({ type: "start", payload: "ltok", extChat: "900", extUser: "77" });
    expect(
      parseMaxUpdate({
        update_type: "message_created",
        message: { sender, recipient, body: { mid: "x", text: "/start" } },
      }),
    ).toMatchObject({ type: "start", payload: null });
    expect(
      parseMaxUpdate({
        update_type: "message_callback",
        callback: { callback_id: "c1", payload: "login:email", user: sender },
        message: { recipient, body: { mid: "m5" } },
      }),
    ).toMatchObject({ type: "callback", callbackId: "c1", data: "login:email", extChat: "900" });
    expect(
      parseMaxUpdate({
        update_type: "message_created",
        message: {
          sender,
          recipient: { chat_id: 1, chat_type: "chat" },
          body: { mid: "x", text: "hi" },
        },
      }).type,
    ).toBe("ignore");
    expect(parseMaxUpdate({ update_type: "message_edited" }).type).toBe("ignore");
  });
});

describe("уведомление", () => {
  test("раздел, заголовок, текст, экранирование", () => {
    expect(
      notificationHtml(
        { kind: "task.assigned", title: "Новая задача <#12>", body: "Проверить & сдать\nАнна" },
        "telegram",
      ),
    ).toBe("<i>Задачи</i>\n<b>Новая задача &lt;#12&gt;</b>\nПроверить &amp; сдать\nАнна");
    expect(notificationHtml({ kind: "test", title: "Проверка", body: null }, "max")).toBe(
      "<i>Портал</i>\n<b>Проверка</b>",
    );
    expect(escapeHtml("a<b>&")).toBe("a&lt;b&gt;&amp;");
  });

  test("длинный текст обрезается до предела мессенджера", () => {
    const html = notificationHtml(
      { kind: "chat.direct", title: "Анна", body: "я".repeat(9000) },
      "max",
    );
    expect(html.length).toBeLessThanOrEqual(4000);
    expect(html.endsWith("…")).toBe(true);
  });

  test("ссылка в портал", () => {
    expect(portalLink("https://portal.ladyfitpro.ru/", "/tasks/12")).toBe(
      "https://portal.ladyfitpro.ru/tasks/12",
    );
    expect(portalLink("https://portal.ladyfitpro.ru", null)).toBe(
      "https://portal.ladyfitpro.ru/notifications",
    );
    expect(portalLink("https://portal.ladyfitpro.ru", "//evil.example")).toBe(
      "https://portal.ladyfitpro.ru/notifications",
    );
    expect(portalLink("http://localhost:8080", "/tasks/1")).toBeNull();
    expect(portalLink(undefined, "/tasks/1")).toBeNull();
  });
});

describe("кнопки и вход", () => {
  test("данные кнопок", () => {
    expect(parseCallback("login:password")).toEqual({ kind: "login", method: "password" });
    expect(parseCallback("login:email")).toEqual({ kind: "login", method: "email" });
    expect(parseCallback("cancel")).toEqual({ kind: "cancel" });
    expect(parseCallback("c:nope")).toEqual({ kind: "unknown" });
  });

  test("команды, почта, код, ссылки", () => {
    expect(parseCommand("/help@lfp_bot")).toBe("help");
    expect(parseCommand("/stop")).toBe("logout");
    expect(parseCommand("Отмена")).toBe("cancel");
    expect(parseCommand("/start")).toBeNull();
    expect(parseCommand("привет")).toBeNull();
    expect(looksLikeEmail(" a@b.ru ")).toBe(true);
    expect(looksLikeEmail("a@b")).toBe(false);
    expect(parseCode("123 456")).toBe("123456");
    expect(parseCode("12345")).toBeNull();
    expect(botLink("telegram", "lfp_bot", "l1")).toBe("https://t.me/lfp_bot?start=l1");
    expect(botLink("max", "lfp_bot")).toBe("https://max.ru/lfp_bot");
  });
});
