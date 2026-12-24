import {
  type BotChat,
  CHANNEL_READ_ONLY,
  escapeHtml,
  extFor,
  headerHtml,
  looksLikeEmail,
  maxUpdateKey,
  notificationHtml,
  parseCallback,
  parseCode,
  parseCommand,
  parseMaxUpdate,
  parseTelegramUpdate,
  pollButtons,
  portalLink,
  postErrorText,
  replyQuoteHtml,
  routeMessage,
  safeFileName,
  sendButton,
  sendKind,
  splitText,
  telegramUpdateKey,
  visibleLength,
} from "./logic";
import { botLink } from "./types";

const tgFrom = { id: 42, is_bot: false, first_name: "Борис", last_name: "Ким", username: "boris" };
const tgChat = { id: 42, type: "private" };

describe("Telegram", () => {
  test("текст и ответ", () => {
    const e = parseTelegramUpdate({
      update_id: 7,
      message: {
        message_id: 10,
        from: tgFrom,
        chat: tgChat,
        text: "Привет",
        reply_to_message: { message_id: 5 },
      },
    });
    expect(e).toMatchObject({
      type: "message",
      extUser: "42",
      extChat: "42",
      name: "Борис Ким",
      username: "boris",
      messageId: "10",
      text: "Привет",
      replyTo: "5",
      files: [],
    });
    expect(telegramUpdateKey({ update_id: 7 })).toBe("u7");
  });

  test("/start с токеном и без", () => {
    const e = parseTelegramUpdate({
      message: { message_id: 1, from: tgFrom, chat: tgChat, text: "/start labc" },
    });
    expect(e).toMatchObject({ type: "start", payload: "labc" });
    const e2 = parseTelegramUpdate({
      message: { message_id: 1, from: tgFrom, chat: tgChat, text: "/start" },
    });
    expect(e2).toMatchObject({ type: "start", payload: null });
  });

  test("группы и боты не обрабатываются", () => {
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
  });

  test("фото — самое крупное, подпись — текст", () => {
    const e = parseTelegramUpdate({
      message: {
        message_id: 3,
        from: tgFrom,
        chat: tgChat,
        caption: "Касса",
        photo: [
          { file_id: "s", width: 90, height: 60 },
          { file_id: "b", width: 1280, height: 853, file_size: 1000 },
        ],
      },
    });
    if (e.type !== "message") throw new Error(e.type);
    expect(e.text).toBe("Касса");
    expect(e.files).toEqual([
      { ref: "b", name: "photo-3.jpg", mime: "image/jpeg", size: 1000, width: 1280, height: 853 },
    ]);
  });

  test("голосовое, документ, геопозиция, контакт, пересылка", () => {
    const voice = parseTelegramUpdate({
      message: {
        message_id: 4,
        from: tgFrom,
        chat: tgChat,
        voice: { file_id: "v", duration: 7, mime_type: "audio/ogg" },
      },
    });
    if (voice.type !== "message") throw new Error();
    expect(voice.files[0]).toMatchObject({ voice: true, duration: 7, mime: "audio/ogg" });

    const doc = parseTelegramUpdate({
      message: {
        message_id: 5,
        from: tgFrom,
        chat: tgChat,
        document: { file_id: "d", file_name: "отчёт.xlsx" },
      },
    });
    if (doc.type !== "message") throw new Error();
    expect(doc.files[0].name).toBe("отчёт.xlsx");
    expect(doc.files[0].mime).toContain("spreadsheetml");

    const loc = parseTelegramUpdate({
      message: {
        message_id: 6,
        from: tgFrom,
        chat: tgChat,
        location: { latitude: 41.7, longitude: 44.8 },
      },
    });
    if (loc.type !== "message") throw new Error();
    expect(loc.text).toContain("yandex.ru/maps");

    const contact = parseTelegramUpdate({
      message: {
        message_id: 7,
        from: tgFrom,
        chat: tgChat,
        contact: { first_name: "Анна", phone_number: "+79990000000" },
      },
    });
    if (contact.type !== "message") throw new Error();
    expect(contact.text).toBe("👤 Контакт: Анна, +79990000000");

    const fwd = parseTelegramUpdate({
      message: {
        message_id: 8,
        from: tgFrom,
        chat: tgChat,
        text: "Цены",
        forward_origin: { type: "user", sender_user: { first_name: "Ольга" } },
      },
    });
    if (fwd.type !== "message") throw new Error();
    expect(fwd.text).toBe("↪ Переслано от Ольга\nЦены");
  });

  test("правка и кнопка", () => {
    expect(
      parseTelegramUpdate({
        edited_message: { message_id: 9, from: tgFrom, chat: tgChat, text: "новое" },
      }),
    ).toMatchObject({ type: "edit", messageId: "9", text: "новое" });
    expect(
      parseTelegramUpdate({
        callback_query: {
          id: "cb",
          from: tgFrom,
          data: "v:5:2",
          message: { message_id: 3, chat: tgChat },
        },
      }),
    ).toMatchObject({
      type: "callback",
      callbackId: "cb",
      data: "v:5:2",
      messageId: "3",
      extChat: "42",
    });
  });

  test("неизвестный тип — объяснить", () => {
    const e = parseTelegramUpdate({
      message: { message_id: 11, from: tgFrom, chat: tgChat, game: {} },
    });
    expect(e).toMatchObject({ type: "message", unsupported: true });
  });
});

describe("MAX", () => {
  const sender = { user_id: 77, first_name: "Борис", last_name: "Ким", username: "bk" };
  const recipient = { chat_id: 900, chat_type: "dialog" };

  test("текст, вложения, ответ", () => {
    const e = parseMaxUpdate({
      update_type: "message_created",
      timestamp: 1,
      message: {
        sender,
        recipient,
        body: {
          mid: "mid.1",
          text: "Смотрите",
          attachments: [
            { type: "image", payload: { url: "https://i/1.jpg" } },
            { type: "file", filename: "план.pdf", size: 10, payload: { url: "https://f/2" } },
            { type: "audio", payload: { url: "https://a/3" } },
            { type: "location", latitude: 55.7, longitude: 37.6 },
          ],
        },
        link: { type: "reply", message: { mid: "mid.0" } },
      },
    });
    if (e.type !== "message") throw new Error(e.type);
    expect(e).toMatchObject({ extUser: "77", extChat: "900", name: "Борис Ким", replyTo: "mid.0" });
    expect(e.files.map((f) => f.name)).toEqual(["photo-1.jpg", "план.pdf", "voice-3.ogg"]);
    expect(e.files[1].mime).toBe("application/pdf");
    expect(e.files[2].voice).toBe(true);
    expect(e.text).toContain("Смотрите\n📍 Геопозиция");
    expect(
      maxUpdateKey({
        update_type: "message_created",
        timestamp: 1,
        message: { body: { mid: "mid.1" } },
      }),
    ).toBe("message_created:1:mid.1");
  });

  test("бот запущен, кнопка, удаление, группы", () => {
    expect(
      parseMaxUpdate({ update_type: "bot_started", chat_id: 900, user: sender, payload: "ltok" }),
    ).toMatchObject({ type: "start", payload: "ltok", extChat: "900", extUser: "77" });
    expect(
      parseMaxUpdate({
        update_type: "message_callback",
        callback: { callback_id: "c1", payload: "login:email", user: sender },
        message: { recipient, body: { mid: "m5" } },
      }),
    ).toMatchObject({ type: "callback", callbackId: "c1", data: "login:email", messageId: "m5" });
    expect(
      parseMaxUpdate({
        update_type: "message_removed",
        message_id: "m9",
        chat_id: 900,
        user_id: 77,
      }),
    ).toEqual({ type: "remove", extChat: "900", extUser: "77", messageId: "m9" });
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
  });

  test("/start текстом", () => {
    expect(
      parseMaxUpdate({
        update_type: "message_created",
        message: { sender, recipient, body: { mid: "x", text: "/start" } },
      }),
    ).toMatchObject({ type: "start", payload: null });
  });
});

describe("отправка", () => {
  test("подпись и экранирование", () => {
    expect(headerHtml("Анна <УК>", "Клуб & Ко")).toBe("<b>Анна &lt;УК&gt;</b> · Клуб &amp; Ко");
    expect(headerHtml("Анна", null)).toBe("<b>Анна</b>");
    expect(escapeHtml("a<b>&")).toBe("a&lt;b&gt;&amp;");
    expect(replyQuoteHtml({ author: "Борис", text: "да" })).toBe("↩ <i>Борис: да</i>");
    expect(replyQuoteHtml(null)).toBe("");
    expect(visibleLength("<b>a&amp;b</b>")).toBe(3);
  });

  test("разбиение длинного текста", () => {
    const text = `${"а".repeat(30)}\n\n${"б".repeat(30)} ${"в".repeat(30)}`;
    const parts = splitText(text, 40);
    expect(parts.every((p) => p.length <= 40)).toBe(true);
    expect(parts.join("")).toBe(text.replace(/\s/g, ""));
    expect(splitText("коротко", 40)).toEqual(["коротко"]);
    expect(splitText("х".repeat(90), 40).map((p) => p.length)).toEqual([40, 40, 10]);
  });

  test("вид файла", () => {
    expect(sendKind("telegram", { mime: "image/jpeg" })).toBe("photo");
    expect(sendKind("telegram", { mime: "image/gif" })).toBe("document");
    expect(sendKind("telegram", { mime: "image/png", size: 11 * 1024 * 1024 })).toBe("document");
    expect(sendKind("max", { mime: "image/png", size: 11 * 1024 * 1024 })).toBe("photo");
    expect(sendKind("telegram", { mime: "audio/webm", voice: true })).toBe("document");
    expect(sendKind("telegram", { mime: "audio/ogg", voice: true })).toBe("voice");
    expect(sendKind("max", { mime: "audio/webm", voice: true })).toBe("voice");
    expect(sendKind("telegram", { mime: "audio/mpeg" })).toBe("audio");
    expect(sendKind("telegram", { mime: "video/mp4" })).toBe("video");
    expect(sendKind("max", { mime: "application/pdf" })).toBe("document");
  });

  test("имена файлов", () => {
    expect(safeFileName('a/b:c*"d.txt', "x")).toBe("a b c d.txt");
    expect(safeFileName("", "file.bin")).toBe("file.bin");
    expect(extFor("photo.JPG", "image/jpeg")).toBe("jpg");
    expect(extFor("blob", "image/png")).toBe("png");
    expect(extFor("blob", "x/y")).toBe("bin");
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
    expect(parseCallback("s:nope")).toEqual({ kind: "unknown" });
    const id = "0f8b6c2e-6a8e-4b8a-9c3a-1d2e3f4a5b6c";
    const data = sendButton(123456789, id, "Собственники").data!;
    expect(parseCallback(data)).toEqual({ kind: "send", pendingId: 123456789, chatId: id });
    expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(64);
    expect(parseCallback("v:12:3")).toEqual({ kind: "vote", outboxId: 12, index: 3 });
    const options = [
      { text: "Да", count: 2, mine: true },
      { text: "Нет", count: 0 },
    ];
    expect(pollButtons(5, options, false)).toEqual([
      [{ text: "✓ Да · 2", data: "v:5:1" }],
      [{ text: "Нет", data: "v:5:2" }],
    ]);
    expect(pollButtons(5, options, true)).toEqual([]);
  });

  test("команды, почта, код, ссылки", () => {
    expect(parseCommand("/help@lfp_bot")).toBe("help");
    expect(parseCommand("/chats")).toBe("chats");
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

describe("куда отправить", () => {
  const chat = (id: string, o: Partial<BotChat> = {}): BotChat => ({
    chat_id: id,
    title: id,
    channel: false,
    writable: true,
    ...o,
  });
  const channel = chat("k", { channel: true, writable: false });

  test("одна группа — сразу в неё, даже если рядом канал", () => {
    expect(routeMessage([chat("a"), channel], null)).toEqual({ to: "a" });
  });
  test("несколько групп — спросить; ответ — в чат сообщения", () => {
    const chats = [chat("a"), chat("b"), channel];
    expect(routeMessage(chats, null)).toEqual({ ask: [chats[0], chats[1]] });
    expect(routeMessage(chats, "b")).toEqual({ to: "b" });
    // Из чата, на который ответили, человека уже убрали.
    expect(routeMessage(chats, "gone")).toEqual({ ask: [chats[0], chats[1]] });
  });
  test("в канал писать нельзя, чатов нет — объяснить", () => {
    expect(routeMessage([chat("a"), channel], "k")).toEqual({ stop: CHANNEL_READ_ONLY });
    expect(routeMessage([channel], null)).toEqual({ stop: CHANNEL_READ_ONLY });
    expect(routeMessage([], null)).toHaveProperty("stop");
    expect(routeMessage([chat("a", { writable: false })], null)).toEqual({
      stop: "В этот чат пишут только администраторы — сообщение не отправлено.",
    });
    expect(postErrorText("chat_bot_channel_read_only")).toBe(CHANNEL_READ_ONLY);
    expect(postErrorText("chat_forbidden")).toContain("не участник");
  });

  test("альбом Telegram узнаётся по media_group_id", () => {
    const e = parseTelegramUpdate({
      message: {
        message_id: 3,
        from: tgFrom,
        chat: tgChat,
        media_group_id: "g1",
        photo: [{ file_id: "b", width: 1, height: 1 }],
      },
    });
    expect(e).toMatchObject({ type: "message", album: "g1" });
  });
});
