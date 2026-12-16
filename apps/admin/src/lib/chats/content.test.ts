import { describe, expect, test } from "bun:test";

import {
  chatMatches,
  deleteMessageText,
  chatTime,
  chatTitle,
  dayLabel,
  docMentions,
  docText,
  isEmojiOnly,
  safeHref,
  snippetParts,
  systemText,
  textDoc,
  unreadLabel,
} from "./content";
import type { ChatDoc } from "./types";

const doc: ChatDoc = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Привет, " },
        { type: "mention", attrs: { id: "u1", label: "Анна" } },
        { type: "text", text: "!", marks: [{ type: "bold" }] },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "раз" }] }],
        },
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "два" }] }],
        },
      ],
    },
    {
      type: "blockquote",
      content: [{ type: "paragraph", content: [{ type: "text", text: "цитата" }] }],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "строка" },
        { type: "hardBreak" },
        { type: "mention", attrs: { id: "all", label: "все" } },
      ],
    },
  ],
};

describe("текст сообщения", () => {
  test("чистый текст и упоминания", () => {
    expect(docText(doc)).toBe("Привет, @Анна!\n• раз\n• два\n> цитата\nстрока\n@все");
    expect(docMentions(doc).sort()).toEqual(["all", "u1"]);
    expect(docText(null)).toBe("");
  });

  test("из обычного текста и обратно", () => {
    expect(docText(textDoc("a\nb"))).toBe("a\nb");
  });

  test("ссылки только безопасные", () => {
    expect(safeHref("https://x.ru")).toBe("https://x.ru");
    expect(safeHref("/kb/1")).toBe("/kb/1");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("//evil")).toBeNull();
    expect(safeHref(5)).toBeNull();
  });
});

describe("подписи", () => {
  const name = (id: string) => ({ a: "Анна", b: "Борис" })[id] ?? "?";

  test("название чата", () => {
    expect(chatTitle({ kind: "self", title: null, peer_id: null }, name)).toBe("Избранное");
    expect(chatTitle({ kind: "direct", title: null, peer_id: "b" }, name)).toBe("Борис");
    expect(chatTitle({ kind: "group", title: "Отдел", peer_id: null }, name)).toBe("Отдел");
  });

  test("системные сообщения", () => {
    expect(systemText({ type: "added", users: ["b"] }, "a", name)).toBe("Анна добавил(а): Борис");
    expect(systemText({ type: "left", users: ["b"] }, "b", name)).toBe("Борис вышел(а) из группы");
    expect(systemText({ type: "created", title: "Отдел" }, "a", name)).toBe(
      "Анна создал(а) группу «Отдел»",
    );
  });

  test("время в списке и дни в переписке", () => {
    const now = new Date(2026, 10, 8, 15, 0);
    expect(chatTime(new Date(2026, 10, 8, 9, 5).toISOString(), now)).toBe("09:05");
    expect(chatTime(new Date(2026, 10, 7, 9, 5).toISOString(), now)).toBe("вчера");
    expect(chatTime(new Date(2026, 10, 4, 9, 5).toISOString(), now)).toBe("ср");
    expect(chatTime(new Date(2026, 9, 3).toISOString(), now)).toBe("3 окт.");
    expect(chatTime(new Date(2025, 9, 3).toISOString(), now)).toBe("3 окт. 2025");
    expect(dayLabel(new Date(2026, 10, 8, 1).toISOString(), now)).toBe("Сегодня");
    expect(dayLabel(new Date(2026, 10, 3).toISOString(), now)).toBe("3 ноября");
  });

  test("поиск по названию и фрагменты", () => {
    expect(chatMatches("Отдел развития", "разв")).toBe(true);
    expect(chatMatches("Алёна", "алена")).toBe(true);
    expect(chatMatches("Отдел", "казань")).toBe(false);
    expect(snippetParts("про ⟦рекламу⟧ и ⟦отчёт⟧.")).toEqual([
      { text: "про ", hit: false },
      { text: "рекламу", hit: true },
      { text: " и ", hit: false },
      { text: "отчёт", hit: true },
      { text: ".", hit: false },
    ]);
    expect(unreadLabel(150)).toBe("99+");
  });
});

describe("папки", () => {
  test("системные и свои, счётчик без звука не считает", async () => {
    const { folderFilter, folderUnread } = await import("./folders");
    const row = (
      id: string,
      kind: "direct" | "group" | "self" | "task",
      unread: number,
      notify = "all",
    ) => ({ id, kind, unread, notify, muted_until: null }) as never;
    const chats = [
      row("a", "direct", 2),
      row("b", "group", 1),
      row("c", "self", 0),
      row("d", "group", 5, "none"),
      row("e", "task", 3),
    ];
    expect(chats.filter(folderFilter("direct", []))).toHaveLength(2);
    expect(chats.filter(folderFilter("group", []))).toHaveLength(2);
    expect(chats.filter(folderFilter("f1", [{ id: "f1", chat_ids: ["a", "d"] }]))).toHaveLength(2);
    expect(folderUnread(chats, folderFilter("all", []))).toBe(2);
    // Обсуждения задач — только в «Задачах», не во «Всех» и не в «Личных».
    expect(chats.filter(folderFilter("all", [])).map((c: { id: string }) => c.id)).not.toContain(
      "e",
    );
    expect(chats.filter(folderFilter("task", [])).map((c: { id: string }) => c.id)).toEqual(["e"]);
  });
});

describe("каналы и состав из оргструктуры", () => {
  test("канал — своя папка, не в «Группах»", async () => {
    const { folderFilter, isChannel } = await import("./folders");
    const chats = [
      { id: "g", kind: "group", settings: {} },
      { id: "c", kind: "group", settings: { channel: true } },
      { id: "d", kind: "direct", settings: {} },
    ] as never[];
    expect(chats.filter(folderFilter("channel", [])).map((c: { id: string }) => c.id)).toEqual([
      "c",
    ]);
    expect(chats.filter(folderFilter("group", [])).map((c: { id: string }) => c.id)).toEqual(["g"]);
    expect(isChannel({ kind: "direct", settings: { channel: true } })).toBe(false);
  });

  test("подписи источников и системной строки", async () => {
    const { sourceText, systemText } = await import("./content");
    expect(sourceText({ kind: "all", unit_id: null, scope: "all", with_subunits: true })).toBe(
      "Вся компания — все люди портала",
    );
    expect(
      sourceText({
        kind: "unit",
        unit_id: "u",
        unit_name: "Отдел развития",
        scope: "heads",
        with_subunits: false,
      }),
    ).toBe("Отдел развития — руководители и заместители");
    expect(
      sourceText({
        kind: "unit",
        unit_id: "u",
        unit_name: "Казань",
        scope: "all",
        with_subunits: true,
      }),
    ).toBe("Казань — все сотрудники, с подразделениями ниже");
    expect(systemText({ type: "channel_created", title: "Новости" }, "a", () => "Анна")).toBe(
      "Анна создал(а) канал «Новости»",
    );
  });
});

describe("отложенные сообщения и адрес", () => {
  test("быстрые варианты «Отправить позже»", async () => {
    const { scheduleOptions } = await import("./content");
    // Чт 12 ноября 2026, 10:07 (время браузера).
    const thu = new Date(2026, 10, 12, 10, 7);
    const o = scheduleOptions(thu);
    expect(o.map((x) => x.label)).toEqual([
      "Через час, в 11:10",
      "Сегодня в 18:00",
      "Завтра в 9:00",
      "В понедельник в 9:00",
    ]);
    expect(o[3].at.getDay()).toBe(1);
    expect(o[3].at.getDate()).toBe(16);
    // Воскресенье вечером: «сегодня» уже нет, понедельник — это «завтра».
    const sun = new Date(2026, 10, 15, 20, 0);
    expect(scheduleOptions(sun).map((x) => x.label)).toEqual([
      "Через час, в 21:00",
      "Завтра в 9:00",
    ]);
  });

  test("подпись времени отложенного", async () => {
    const { scheduledLabel, toLocalInput } = await import("./content");
    const now = new Date(2026, 10, 12, 10, 0);
    expect(scheduledLabel(new Date(2026, 10, 12, 18, 0).toISOString(), now)).toBe(
      "сегодня в 18:00",
    );
    expect(scheduledLabel(new Date(2026, 10, 13, 9, 5).toISOString(), now)).toBe("завтра в 09:05");
    expect(scheduledLabel(new Date(2026, 10, 16, 9, 0).toISOString(), now)).toBe(
      "пн, 16 нояб. в 09:00",
    );
    expect(toLocalInput(new Date(2026, 0, 5, 7, 3))).toBe("2026-01-05T07:03");
  });

  test("папки и отложенные — в адресе", async () => {
    const { chatsSearch } = await import("./search-params");
    expect(chatsSearch({ f: "channel", m: "12", scheduled: "1" })).toEqual({
      f: "channel",
      m: 12,
      scheduled: true,
    });
    expect(chatsSearch({ f: "project" })).toEqual({ f: "project" });
    expect(chatsSearch({ f: "bad folder" })).toEqual({});
  });
});

describe("isEmojiOnly", () => {
  test("до трёх эмодзи — крупно", () => {
    expect(isEmojiOnly("👍")).toBe(true);
    expect(isEmojiOnly("😀 😀 🎉")).toBe(true);
    expect(isEmojiOnly("👨‍👩‍👧")).toBe(true);
    expect(isEmojiOnly("👍🏽")).toBe(true);
    expect(isEmojiOnly("🇷🇺")).toBe(true);
    expect(isEmojiOnly("❤️")).toBe(true);
  });
  test("текст, цифры и длинные ряды — обычным размером", () => {
    expect(isEmojiOnly("")).toBe(false);
    expect(isEmojiOnly("ок 👍")).toBe(false);
    expect(isEmojiOnly("123")).toBe(false);
    expect(isEmojiOnly("#")).toBe(false);
    expect(isEmojiOnly("😀😀😀😀")).toBe(false);
  });
});

describe("deleteMessageText", () => {
  const f = (mime: string, voice = false) => ({ path: "c/x", name: "x", mime, voice });
  test("без файлов — прежний текст", () => {
    expect(deleteMessageText([])).toBe("Его не увидит никто в чате. Вернуть нельзя.");
    expect(deleteMessageText(undefined)).toBe("Его не увидит никто в чате. Вернуть нельзя.");
  });
  test("с файлами — предупреждение, что они сотрутся с сервера", () => {
    expect(deleteMessageText([f("image/webp")])).toContain(
      "Фото из сообщения будут удалены с сервера насовсем.",
    );
    expect(deleteMessageText([f("image/png"), f("image/jpeg"), f("application/pdf")])).toContain(
      "Фото (2) и файл из сообщения",
    );
    expect(deleteMessageText([f("audio/webm", true)])).toContain("Голосовое из сообщения");
  });
});
