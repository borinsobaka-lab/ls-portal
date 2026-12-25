import { describe, expect, test } from "bun:test";

import { parseToolArgs, resultText, ToolError, type ToolContext, type ToolDef } from "../tool";
import {
  budgetWindow,
  chatBody,
  MAX_MENTIONS,
  mentionNodes,
  MESSAGES_BUDGET,
  messagesBySeq,
  pooled,
  seqRuns,
} from "./chats-common.server";
import { CHAT_TOOLS } from "./chats.server";
import { COMPANY_TOOLS } from "./company.server";
import { NOTIFICATION_TOOLS } from "./notifications.server";
import { PORTAL_TOOLS } from "./portal.server";

const ME = "00000000-0000-4000-8000-000000000001";
const ANNA = "00000000-0000-4000-8000-000000000002";
const GHOST = "00000000-0000-4000-8000-000000000003";
const CHAT = "00000000-0000-4000-8000-0000000000c1";

type Call = { fn: string; args: Record<string, unknown> };
type Handler = (args: Record<string, unknown>) => unknown;

/** Контекст инструмента с базой-заглушкой: RPC — из таблицы обработчиков, вызовы записываются. */
function fakeCtx(handlers: Record<string, Handler>, names: Record<string, string> = {}) {
  const calls: Call[] = [];
  let active = 0;
  let peak = 0;
  const ctx = {
    userId: ME,
    rights: [],
    connection: { id: "c", name: "Агент", sections: ["chats"], canWrite: true },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      calls.push({ fn, args });
      const handler = handlers[fn];
      if (!handler) throw new Error(`нет заглушки RPC ${fn}`);
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return handler(args);
    },
    link: (path: string) => `https://portal.test${path}`,
    async people(ids: Iterable<string | null | undefined>) {
      const out: Record<string, string> = {};
      for (const id of ids) if (id && names[id]) out[id] = names[id];
      return out;
    },
    timeZone: async () => "Europe/Moscow",
  } as unknown as ToolContext;
  return { ctx, calls, peak: () => peak };
}

const tool = (list: ToolDef[], name: string) => {
  const found = list.find((t) => t.name === name);
  if (!found) throw new Error(`нет инструмента ${name}`);
  return found;
};

async function run(t: ToolDef, args: Record<string, unknown>, ctx: ToolContext) {
  const parsed = parseToolArgs(t, args);
  if (!parsed.ok) throw new Error(parsed.error);
  return (await t.run(parsed.value, ctx)) as Record<string, unknown>;
}

const failure = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof ToolError ? e.message : `не ToolError: ${String(e)}`;
  }
};

const message = (seq: number, text: string, extra: Record<string, unknown> = {}) => ({
  id: `m${seq}`,
  chat_id: CHAT,
  seq,
  kind: "text",
  author_id: ANNA,
  created_at: "2026-12-24T10:00:00+00:00",
  content: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  },
  text,
  ...extra,
});

const brief = (extra: Record<string, unknown> = {}) => ({
  id: CHAT,
  kind: "group",
  title: "Команда",
  description: null,
  settings: {},
  peer_id: null,
  parent_id: null,
  parent_title: null,
  member_count: 3,
  my_role: "owner",
  notify: "all",
  muted_until: null,
  pinned_at: null,
  last_seq: 100,
  last_read_seq: 40,
  created_at: "2026-12-01T10:00:00+00:00",
  created_by: ME,
  ...extra,
});

describe("пачки и бюджет", () => {
  test("pooled: не больше предела сразу, ответы в порядке входа", async () => {
    let active = 0;
    let peak = 0;
    const out = await pooled([5, 1, 4, 2, 3, 6, 7, 8, 9], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n * 2;
    });
    expect(out).toEqual([10, 2, 8, 4, 6, 12, 14, 16, 18]);
    expect(peak).toBe(3);
    expect(await pooled([], 6, async () => 1)).toEqual([]);
  });

  test("budgetWindow: от конца, от начала, вокруг якоря; якорь входит всегда", () => {
    const sizes = [10, 10, 10, 10, 10];
    expect(budgetWindow(sizes, 4, 25)).toEqual({ from: 3, to: 5 });
    expect(budgetWindow(sizes, 0, 25)).toEqual({ from: 0, to: 2 });
    expect(budgetWindow(sizes, 2, 30)).toEqual({ from: 1, to: 4 });
    expect(budgetWindow(sizes, 2, 1000)).toEqual({ from: 0, to: 5 });
    expect(budgetWindow([500], 0, 10)).toEqual({ from: 0, to: 1 });
    expect(budgetWindow([], 0, 10)).toEqual({ from: 0, to: 0 });
    // Окно сплошное: большой сосед останавливает свою сторону, а не пропускается.
    expect(budgetWindow([10, 500, 10, 10], 2, 40)).toEqual({ from: 2, to: 4 });
  });

  test("seqRuns: близкие номера — одним отрезком, далёкие — отдельными", () => {
    expect(seqRuns([5, 3, 4, 3])).toEqual([{ from: 3, count: 3 }]);
    expect(seqRuns([1, 150, 1000, 1010, 5000])).toEqual([
      { from: 1, count: 150 },
      { from: 1000, count: 11 },
      { from: 5000, count: 1 },
    ]);
    expect(seqRuns([1, 201])).toEqual([
      { from: 1, count: 1 },
      { from: 201, count: 1 },
    ]);
  });

  test("messagesBySeq: далёкие номера — параллельно, не больше 6 запросов сразу", async () => {
    const seqs = Array.from({ length: 50 }, (_, i) => 1 + i * 1000);
    const { ctx, calls, peak } = fakeCtx({
      chat_messages_page: (a) => [message(Number(a.p_after) + 1, "текст")],
    });
    const found = await messagesBySeq(ctx, CHAT, seqs);
    expect(found.map((m) => m.seq)).toEqual(seqs);
    expect(calls.length).toBe(50);
    expect(peak()).toBeLessThanOrEqual(6);
    expect(peak()).toBeGreaterThan(1);
    expect(
      await failure(messagesBySeq(fakeCtx({ chat_messages_page: () => [] }).ctx, CHAT, [7])),
    ).toContain("№7");
  });
});

describe("упоминания", () => {
  test("подпись — по id из справочника, а не как написал агент", async () => {
    const { ctx } = fakeCtx({}, { [ANNA]: "Анна Петрова" });
    const body = await chatBody(ctx, `Привет, [@Генеральный директор](mention:${ANNA})!`);
    const [node] = mentionNodes(body.content);
    expect(node.attrs).toEqual({ id: ANNA, label: "Анна Петрова" });
    expect(body.text).toBe("Привет, @Анна Петрова!");
  });

  test("человека с таким id нет — обычный текст, @все — своя подпись", async () => {
    const { ctx } = fakeCtx({}, {});
    const body = await chatBody(ctx, `[@Кто-то](mention:${GHOST}) и [@everyone](mention:all)`);
    const nodes = mentionNodes(body.content);
    expect(nodes.length).toBe(1);
    expect(nodes[0].attrs).toEqual({ id: "all", label: "все" });
    expect(body.text).toBe("@Кто-то и @все");
  });

  test("больше 20 упоминаний — отказ; пустое сообщение — отказ", async () => {
    const { ctx } = fakeCtx({}, { [ANNA]: "Анна" });
    const many = Array.from({ length: MAX_MENTIONS + 1 }, () => `[@А](mention:${ANNA})`).join(" ");
    expect(await failure(chatBody(ctx, many))).toContain("не больше 20");
    expect(await failure(chatBody(ctx, "   "))).toContain("Пустое");
    const ok = Array.from({ length: MAX_MENTIONS }, () => `[@А](mention:${ANNA})`).join(" ");
    expect(mentionNodes((await chatBody(ctx, ok)).content).length).toBe(MAX_MENTIONS);
  });
});

describe("chats_history", () => {
  const history = tool(CHAT_TOOLS, "chats_history");

  test("before_seq, after_seq и around_seq вместе — отказ", async () => {
    const { ctx, calls } = fakeCtx({});
    expect(
      await failure(run(history, { chat_id: CHAT, before_seq: 10, after_seq: 5 }, ctx)),
    ).toContain("только один");
    expect(calls.length).toBe(0);
  });

  test("один лёгкий запрос чата вместо списка; курсоры — перед сообщениями", async () => {
    const page = Array.from({ length: 30 }, (_, i) => message(71 + i, `сообщение ${i}`));
    const { ctx, calls } = fakeCtx(
      { chat_brief: () => brief(), chat_messages_page: () => page },
      { [ANNA]: "Анна" },
    );
    const out = await run(history, { chat_id: CHAT }, ctx);
    expect(calls.map((c) => c.fn).sort()).toEqual(["chat_brief", "chat_messages_page"]);
    const keys = Object.keys(out);
    expect(keys.indexOf("has_older")).toBeLessThan(keys.indexOf("messages"));
    expect(keys[keys.length - 1]).toBe("messages");
    expect(out.has_older).toBe("есть: before_seq = 71");
    expect(out.has_newer).toBeUndefined();
    expect((out.messages as unknown[]).length).toBe(30);
  });

  test("длинные сообщения: последние — целиком, остаток — точным курсором, ответ не режется", async () => {
    const long = "я".repeat(9000);
    const page = Array.from({ length: 30 }, (_, i) => message(71 + i, long));
    const { ctx } = fakeCtx(
      { chat_brief: () => brief(), chat_messages_page: () => page },
      { [ANNA]: "Анна" },
    );
    const out = await run(history, { chat_id: CHAT }, ctx);
    const messages = out.messages as { seq: number; text: string }[];
    expect(messages.length).toBeLessThan(30);
    expect(messages.length).toBeGreaterThanOrEqual(4);
    // От якоря запроса: без параметров — самые новые.
    expect(messages[messages.length - 1].seq).toBe(100);
    expect(messages[messages.length - 1].text.length).toBe(9000);
    expect(out.has_older).toBe(`есть: before_seq = ${messages[0].seq}`);
    expect(String(out.shortened)).toContain(`показано ${messages.length} из 30`);
    const text = resultText(out);
    expect(text.length).toBeLessThan(MESSAGES_BUDGET + 5000);
    expect(text).not.toContain("ответ обрезан");

    // after_seq — от начала страницы, курсор продолжает с последнего показанного.
    const next = await run(history, { chat_id: CHAT, after_seq: 70 }, ctx);
    const forward = next.messages as { seq: number }[];
    expect(forward[0].seq).toBe(71);
    expect(next.has_newer).toBe(`есть: after_seq = ${forward[forward.length - 1].seq}`);

    // around_seq — окно вокруг сообщения.
    const around = await run(history, { chat_id: CHAT, around_seq: 85 }, ctx);
    const window = around.messages as { seq: number }[];
    expect(window[0].seq).toBeLessThan(85);
    expect(window[window.length - 1].seq).toBeGreaterThan(85);
  });
});

describe("действия", () => {
  test("chats_edit_message: опрос править нельзя", async () => {
    const edit = tool(CHAT_TOOLS, "chats_edit_message");
    const poll = { question: "Когда?", options: [], multiple: false, anonymous: false, voters: 0 };
    const { ctx, calls } = fakeCtx({
      chat_messages_page: () => [message(5, "Опрос: Когда?", { author_id: ME, poll })],
    });
    expect(await failure(run(edit, { chat_id: CHAT, seq: 5, text: "Новый" }, ctx))).toContain(
      "опрос",
    );
    expect(calls.some((c) => c.fn === "chat_edit")).toBe(false);
  });

  test("подтверждение клиента: закрыть опрос, «Прочитал», состав, правка — да; прочитано — нет", () => {
    const destructive = (name: string) => tool(CHAT_TOOLS, name).destructive;
    for (const name of [
      "chats_poll_close",
      "chats_ack",
      "chats_sources_set",
      "chats_edit_message",
    ]) {
      expect(destructive(name)).toBe(true);
    }
    expect(destructive("chats_mark_read")).toBe(false);
    expect(destructive("chats_send")).toBe(false);
  });

  test("chats_set_my_settings: закреп не удался — уведомления сохранены, в ответе warning", async () => {
    const settings = tool(CHAT_TOOLS, "chats_set_my_settings");
    const { ctx, calls } = fakeCtx({
      chat_brief: () => brief(),
      chat_set_notify: () => null,
      chat_set_pinned: () => {
        throw new ToolError("Слишком много закреплённых [chat_pin_limit]");
      },
    });
    const out = await run(settings, { chat_id: CHAT, notify: "mentions", pinned: true }, ctx);
    expect(out.notify).toBe("mentions");
    expect(out.pinned).toBe(false);
    expect(String(out.warning)).toContain("chat_pin_limit");
    // Один лёгкий запрос чата, без списка чатов.
    expect(calls.filter((c) => c.fn === "chat_brief").length).toBe(1);
    expect(calls.some((c) => c.fn === "chat_list")).toBe(false);

    // Единственный шаг упал — обычный отказ.
    const only = fakeCtx({
      chat_brief: () => brief(),
      chat_set_pinned: () => {
        throw new ToolError("нет [chat_forbidden]");
      },
    });
    expect(await failure(run(settings, { chat_id: CHAT, pinned: true }, only.ctx))).toContain(
      "chat_forbidden",
    );
  });

  test("chats_update: темы не включились — название сохранено, в ответе warning", async () => {
    const update = tool(CHAT_TOOLS, "chats_update");
    const { ctx, calls } = fakeCtx({
      chat_brief: () => brief({ title: "Новое" }),
      chat_update: () => null,
      chat_topics_enable: () => {
        throw new ToolError("В канале тем нет [chat_topics_invalid]");
      },
    });
    const out = await run(update, { chat_id: CHAT, title: "Новое", topics: true }, ctx);
    expect(out.title).toBe("Новое");
    expect(String(out.warning)).toContain("chat_topics_invalid");
    expect(calls.some((c) => c.fn === "chat_list")).toBe(false);
  });

  test("chats_unread: общий бюджет ответа и не больше 6 запросов сразу", async () => {
    const unread = tool(CHAT_TOOLS, "chats_unread");
    const rows = Array.from({ length: 20 }, (_, i) => ({
      ...brief({ id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}` }),
      unread: 30,
      mentions: 0,
      last_message: null,
      last_message_at: `2026-12-24T10:${String(59 - i).padStart(2, "0")}:00+00:00`,
    }));
    const { ctx, peak } = fakeCtx(
      {
        chat_list: () => rows,
        chat_messages_page: (a) =>
          Array.from({ length: Number(a.p_limit) }, (_, i) =>
            message(Number(a.p_after) + 1 + i, "ю".repeat(3000)),
          ),
      },
      { [ANNA]: "Анна" },
    );
    const out = await run(unread, { limit: 20, messages_per_chat: 30 }, ctx);
    expect(peak()).toBeLessThanOrEqual(6);
    const chats = out.chats as { messages?: unknown[]; more?: string }[];
    expect(chats.length).toBe(20);
    expect(chats[0].messages?.length).toBeGreaterThan(0);
    // Кому места не хватило — счётчики и курсор с того места, где остановились.
    expect(chats[19].messages ?? []).toEqual([]);
    expect(chats[19].more).toBe("есть ещё: chats_history, after_seq = 40");
    const text = resultText(out);
    expect(text).not.toContain("ответ обрезан");
    expect(Object.keys(out).indexOf("more_chats")).toBeLessThan(Object.keys(out).indexOf("chats"));
  });
});

describe("уведомления", () => {
  const update = tool(NOTIFICATION_TOOLS, "notifications_settings_update");

  test("«Не беспокоить» — не дальше 30 дней и не в прошлом", async () => {
    const { ctx, calls } = fakeCtx({
      portal_settings_save: (a) => ({ timezone: "Europe/Moscow", prefs: {}, ...(a.p as object) }),
    });
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    expect(await failure(run(update, { dnd_until: at(31) }, ctx))).toContain("30 дней");
    expect(await failure(run(update, { dnd_until: at(-1) }, ctx))).toContain("в прошлом");
    expect(calls.length).toBe(0);
    await run(update, { dnd_until: at(29) }, ctx);
    await run(update, { dnd_until: null }, ctx);
    expect(calls.map((c) => (c.args.p as { dnd_until: unknown }).dnd_until === null)).toEqual([
      false,
      true,
    ]);
  });

  test("время без смещения не проходит проверку параметров", () => {
    const bad = parseToolArgs(update, { dnd_until: "завтра в десять" });
    expect(bad.ok).toBe(false);
    const list = tool(NOTIFICATION_TOOLS, "notifications_list");
    expect(parseToolArgs(list, { before: "вчера" }).ok).toBe(false);
    expect(parseToolArgs(list, { before: "2026-12-24T10:00:00.123456+00:00" }).ok).toBe(true);
  });

  test("«Прочитать все»: число — по видимой ленте, а не сколько строк тронула база", async () => {
    const mark = tool(NOTIFICATION_TOOLS, "notifications_mark_read");
    let unread = 4;
    const { ctx } = fakeCtx({
      notif_unread_count: () => unread,
      notif_mark_read: () => {
        unread = 0;
        return 57; // вместе со скрытыми строками сообщений чатов
      },
    });
    expect(await run(mark, { all: true }, ctx)).toEqual({ marked: 4, unread_left: 0 });
  });
});

describe("компания и общие", () => {
  const save = tool(COMPANY_TOOLS, "company_absence_save");
  const existing = {
    id: "00000000-0000-4000-8000-0000000000a1",
    user_id: ANNA,
    kind: "vacation",
    starts_on: "2026-12-20",
    ends_on: "2026-12-30",
    note: "Сочи",
    can_edit: true,
  };

  test("правка отсутствия по id: человек, вид и заметка остаются прежними", async () => {
    const { ctx, calls } = fakeCtx(
      { people_absences_list: () => [existing], people_absence_save: () => existing.id },
      { [ANNA]: "Анна" },
    );
    await run(save, { id: existing.id, to: "2027-01-05" }, ctx);
    expect(calls.find((c) => c.fn === "people_absence_save")?.args).toEqual({
      p_id: existing.id,
      p_user: ANNA,
      p_kind: "vacation",
      p_from: "2026-12-20",
      p_to: "2027-01-05",
      p_note: "Сочи",
    });
    // note: null — убрать заметку явно.
    await run(save, { id: existing.id, note: null }, ctx);
    expect(calls.filter((c) => c.fn === "people_absence_save")[1].args.p_note).toBeNull();
  });

  test("правка: запись не нашлась — отказ, а не запись на вызывающего; новая — нужны поля", async () => {
    const { ctx, calls } = fakeCtx({
      people_absences_list: () => [],
      people_absence_save: () => "x",
    });
    expect(await failure(run(save, { id: existing.id, to: "2027-01-05" }, ctx))).toContain(
      "не найдена",
    );
    expect(await failure(run(save, { from: "2027-01-01" }, ctx))).toContain("kind, from и to");
    expect(calls.some((c) => c.fn === "people_absence_save")).toBe(false);
    await run(save, { kind: "sick", from: "2027-01-01", to: "2027-01-02" }, ctx);
    expect(calls.find((c) => c.fn === "people_absence_save")?.args.p_user).toBe(ME);
  });

  test("день рождения: show_year не передан — остаётся как было", async () => {
    const set = tool(COMPANY_TOOLS, "company_birthday_set");
    const info = { day: "05-17", year: 1990, show_year: true, can_edit: true };
    const { ctx, calls } = fakeCtx(
      { people_birthday_get: () => info, people_birthday_save: () => null },
      { [ME]: "Я" },
    );
    await run(set, { date: "1990-05-18" }, ctx);
    await run(set, { date: "1990-05-18", show_year: false }, ctx);
    const saves = calls
      .filter((c) => c.fn === "people_birthday_save")
      .map((c) => c.args.p_show_year);
    expect(saves).toEqual([true, false]);
  });

  test("portal_me — своя карточка, без всего справочника людей", async () => {
    const me = tool(PORTAL_TOOLS, "portal_me");
    const { ctx, calls } = fakeCtx({
      person_card: () => ({
        full_name: "Иван Петров",
        email: "ivan@example.com",
        phone: null,
        position_name: "Директор",
        user_type: "hq",
        units: [{ name: "Дирекция", role: "head" }],
        clubs: [],
      }),
    });
    const out = await run(me, {}, ctx);
    expect(calls.map((c) => c.fn)).toEqual(["person_card"]);
    expect(calls[0].args).toEqual({ p_user: ME });
    expect(out.user).toMatchObject({
      id: ME,
      name: "Иван Петров",
      position: "Директор",
      type: "управляющая компания",
      units: ["Дирекция (руководитель)"],
    });
  });

  test("people_find — ищет база, страницы по offset, next_offset перед списком", async () => {
    const find = tool(PORTAL_TOOLS, "people_find");
    const row = (i: number) => ({
      user_id: `00000000-0000-4000-8000-00000000010${i}`,
      full_name: `Человек ${i}`,
      visible: true,
      can_message: true,
      can_task: false,
      can_meet: true,
    });
    const { ctx, calls } = fakeCtx({
      company_people_find: () => ({ total: 5, people: [row(2), row(3)] }),
    });
    const out = await run(find, { query: "человек", limit: 2, offset: 2 }, ctx);
    expect(calls[0].args).toEqual({ p_query: "человек", p_limit: 2, p_offset: 2 });
    expect(out.total).toBe(5);
    expect(out.next_offset).toBe(4);
    expect(Object.keys(out).indexOf("next_offset")).toBeLessThan(
      Object.keys(out).indexOf("people"),
    );
    expect((out.people as { can: string[] }[])[0].can).toEqual(["писать", "звать на встречи"]);
  });
});
