import { z } from "zod/v4";

import { sourceText } from "@/lib/chats/content";
import { mergeTopics, sortChats, topicsOf } from "@/lib/chats/topics";
import type { ChatFolder, ChatMember, ChatSearchHit, ChatSource } from "@/lib/chats/types";

import { zonedIso } from "../time";
import { defineTool, ToolError, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  budgetWindow,
  chatName,
  chatOf,
  chatsByIds,
  chatType,
  chatUrl,
  fetchPage,
  fileLabel,
  forwardChatIds,
  isMuted,
  jsonSize,
  loadChat,
  loadChats,
  messageBySeq,
  messageView,
  MESSAGES_BUDGET,
  peopleIds,
  pooled,
  previewView,
  RPC_POOL,
  TYPE_HELP,
  viewOptions,
  zChat,
  zSeq,
  type ChatMessage,
  type ChatRow,
  type Names,
} from "./chats-common.server";
import { CHAT_MANAGE_TOOLS } from "./chats-manage.server";
import { CHAT_MESSAGE_TOOLS } from "./chats-messages.server";

/**
 * «Чаты» — чтение: список чатов, сведения о чате, переписка страницами, поиск,
 * «что нового», закреплённые, файлы и ссылки, папки, свои отложенные. Те же
 * RPC, что у портала (`chat_*`). Чтение переписки чат прочитанным НЕ отмечает
 * (`chat_messages_page` ничего не пишет) — «прочитано» ставит только
 * chats_mark_read. Действия — chats-messages.server.ts и chats-manage.server.ts.
 */

const norm = (v: string) => v.toLowerCase().replace(/ё/g, "е");

function chatBrief(c: ChatRow, chats: ChatRow[], names: Names, tz: string, ctx: ToolContext) {
  const topics = c.kind === "group" ? topicsOf(chats, c.id) : [];
  return {
    id: c.id,
    type: chatType(c),
    title: chatName(c, chats, names),
    peer_id: c.kind === "direct" ? c.peer_id : undefined,
    members: c.kind === "direct" || c.kind === "self" ? undefined : c.member_count,
    my_role: c.kind === "direct" || c.kind === "self" ? undefined : c.my_role,
    unread: c.unread || undefined,
    mentions: c.mentions || undefined,
    muted: isMuted(c) || undefined,
    pinned: c.pinned_at ? true : undefined,
    topics: topics.length || undefined,
    last: previewView(c.last_message, c.last_message_at, names, tz),
    last_in_topic: c.last_topic ?? undefined,
    url: chatUrl(ctx, c.id),
  };
}

const list = defineTool({
  name: "chats_list",
  section: "chats",
  title: "Список чатов",
  description: `Чаты сотрудника, как список раздела «Чаты»: закреплённые сверху, дальше по последнему сообщению.
    ${TYPE_HELP} В строке: id чата, тип, название (у личного — имя собеседника и peer_id), число участников,
    unread — непрочитанных чужих сообщений (не больше 100), mentions — упоминаний и ответов сотруднику, muted — без
    звука, last — последнее сообщение. У группы с темами темы свёрнуты в её строку (topics — сколько тем, unread — с
    темами); сами темы с их id — chats_get. Найти чат по названию или имени собеседника — query. Переписка —
    chats_history, только непрочитанное по всем чатам — chats_unread.`,
  input: {
    type: z
      .enum(["all", "direct", "group", "channel", "project"])
      .default("all")
      .describe("Какие чаты: все, личные (и «Избранное»), группы, каналы, чаты проектов"),
    query: z
      .string()
      .max(200)
      .optional()
      .describe("Слова из названия чата или имени собеседника (все должны встретиться)"),
    unread_only: z.boolean().default(false).describe("Только чаты с непрочитанным"),
    folder_id: z.guid().optional().describe("Только чаты своей папки — id папки из chats_folders"),
    limit: zLimit(200, 50),
    offset: z.number().int().min(0).default(0).describe("Сколько строк пропустить"),
  },
  async run(a, ctx) {
    const [chats, folders] = await Promise.all([
      loadChats(ctx),
      a.folder_id ? ctx.rpc<ChatFolder[] | null>("chat_folders_list") : null,
    ]);
    const words = norm(a.query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    // Имена — только тех, кто нужен: для поиска по имени — собеседники личных чатов, дальше — люди страницы.
    const peers = words.length ? await ctx.people(chats.map((c) => c.peer_id)) : {};
    const inFolder = a.folder_id
      ? new Set((folders ?? []).find((f) => f.id === a.folder_id)?.chat_ids ?? [])
      : null;
    const rows = sortChats(mergeTopics(chats)).filter((c) => {
      const type = chatType(c);
      if (a.type === "direct") {
        if (type !== "direct" && type !== "self") return false;
      } else if (a.type !== "all" && type !== a.type) return false;
      if (a.unread_only && !c.unread) return false;
      if (inFolder && !inFolder.has(c.id)) return false;
      if (words.length) {
        const hay = norm(
          [chatName(c, chats, peers), ...topicsOf(chats, c.id).map((t) => t.title ?? "")].join(" "),
        );
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    const page = rows.slice(a.offset, a.offset + a.limit);
    const [names, tz] = await Promise.all([ctx.people(peopleIds(page)), ctx.timeZone()]);
    return {
      total: rows.length,
      next_offset: a.offset + page.length < rows.length ? a.offset + page.length : undefined,
      chats: page.map((c) => chatBrief(c, chats, names, tz, ctx)),
    };
  },
});

/** Сколько знаков текста закреплённого сообщения отдаём в списке. */
const PINNED_CLIP = 2000;

const SETTING: Record<string, string> = { admins: "владелец и админы", all: "все участники" };

const get = defineTool({
  name: "chats_get",
  section: "chats",
  title: "Сведения о чате",
  description: `Чат подробно: тип, название, описание, роль сотрудника (owner — владелец, admin — админ, member —
    участник), его уведомления (notify: all — все, mentions — только упоминания и ответы, none — нет; muted_until —
    тишина до), правила группы (кто пишет, закрепляет, добавляет участников), участники с id и ролями (auto — из
    оргструктуры, вручную не убрать), темы группы с их id (тема — отдельный чат: её id передавайте в chats_history,
    chats_send), состав из оргструктуры, last_seq и last_read_seq (до какого сообщения сотрудник дочитал). У личного
    чата can_write = false — писать этому человеку сотруднику нельзя («Кому можно»).`,
  input: {
    chat_id: zChat(),
    members_limit: z
      .number()
      .int()
      .min(0)
      .max(500)
      .default(50)
      .describe("Сколько участников вернуть (0 — без списка)"),
    members_offset: z.number().int().min(0).default(0).describe("Сколько участников пропустить"),
  },
  async run(a, ctx) {
    const chats = await loadChats(ctx);
    const c = chatOf(chats, a.chat_id);
    const shared = c.kind === "group" || c.kind === "project" || c.kind === "topic";
    const [members, sources, state] = await Promise.all([
      a.members_limit > 0 && c.kind !== "self"
        ? ctx.rpc<ChatMember[] | null>("chat_members_list", { p_chat: c.id })
        : null,
      c.kind === "group"
        ? ctx.rpc<{ sources: ChatSource[]; can_edit: boolean }>("chat_sources_get", {
            p_chat: c.id,
          })
        : null,
      c.kind === "direct"
        ? ctx.rpc<{ post: boolean }>("chat_direct_state", { p_chat: c.id })
        : null,
    ]);
    const shown = (members ?? []).slice(a.members_offset, a.members_offset + a.members_limit);
    const topics = c.kind === "group" ? topicsOf(chats, c.id) : [];
    const [names, tz] = await Promise.all([
      ctx.people(peopleIds(c, shown, topics)),
      ctx.timeZone(),
    ]);
    const group = c.kind === "topic" ? chats.find((g) => g.id === c.parent_id) : undefined;
    const s = c.settings ?? {};
    return {
      id: c.id,
      type: chatType(c),
      title: chatName(c, chats, names),
      description: c.description,
      peer:
        c.kind === "direct" && c.peer_id ? { id: c.peer_id, name: names[c.peer_id] } : undefined,
      can_write: state ? state.post : undefined,
      group: group ? { id: group.id, title: group.title } : undefined,
      project_id: s.project_id,
      my_role: shared ? c.my_role : undefined,
      notify: c.notify,
      muted_until: zonedIso(c.muted_until, tz),
      pinned_in_list: c.pinned_at ? true : undefined,
      rules:
        c.kind === "group"
          ? {
              who_posts: SETTING[s.post ?? "all"],
              who_pins: SETTING[s.pin ?? "admins"],
              who_adds_members: SETTING[s.add ?? "admins"],
              topics: s.topics
                ? `включены, темы заводят: ${SETTING[s.topic_create ?? "admins"]}`
                : undefined,
            }
          : c.kind === "topic"
            ? { closed: s.closed ? "тема закрыта: пишут только владелец и админы" : undefined }
            : undefined,
      members_from_structure: (sources?.sources ?? []).map(sourceText),
      last_seq: c.last_seq,
      last_read_seq: c.last_read_seq,
      unread: c.unread || undefined,
      mentions: c.mentions || undefined,
      created_at: zonedIso(c.created_at, tz),
      members_total: c.member_count,
      members: shown.map((m) => ({
        id: m.user_id,
        name: names[m.user_id] ?? "Сотрудник",
        role: shared ? m.role : undefined,
        auto: m.source === "auto" || undefined,
        read_up_to_seq: Number(m.last_read_seq) || undefined,
      })),
      members_next_offset:
        members && a.members_offset + shown.length < members.length
          ? a.members_offset + shown.length
          : undefined,
      topics: topics.map((t) => ({
        id: t.id,
        title: t.title,
        closed: t.settings?.closed || undefined,
        unread: t.unread || undefined,
        mentions: t.mentions || undefined,
        last: previewView(t.last_message, t.last_message_at, names, tz),
      })),
      url: chatUrl(ctx, c.id),
    };
  },
});

const history = defineTool({
  name: "chats_history",
  section: "chats",
  title: "Переписка чата",
  description: `Сообщения чата страницей, по возрастанию номера (seq). Без параметров места — последние limit
    сообщений; before_seq — страница старше этого номера (листать назад: before_seq = seq первого из полученных);
    after_seq — страница новее (например, after_seq = last_read_seq — непрочитанное); around_seq — окно вокруг
    сообщения (контекст находки из chats_search). В сообщении: seq, автор, время в поясе сотрудника, текст (Markdown;
    упоминание — [@Имя](mention:id)), mine — своё, reply_to — на что ответ, forwarded_from — откуда переслано, files —
    вложения («голосовое 0:42», имя файла с типом), reactions, poll — опрос, read_confirm — «Прочитал» у поста
    канала, system — служебная строка (создали группу, добавили человека). Чтение НЕ отмечает чат прочитанным —
    для этого chats_mark_read. Тема группы — отдельный чат: её id из chats_get.`,
  input: {
    chat_id: zChat(),
    before_seq: zSeq("Сообщения старше этого номера").optional(),
    after_seq: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Сообщения новее этого номера (seq); 0 — с самого начала чата"),
    around_seq: zSeq("Окно вокруг этого сообщения").optional(),
    limit: zLimit(100, 30),
  },
  async run(a, ctx) {
    const places = [a.before_seq, a.after_seq, a.around_seq].filter((v) => v !== undefined);
    if (places.length > 1) {
      throw new ToolError(
        "before_seq, after_seq и around_seq — только один из них за вызов (или ни одного — последние сообщения)",
      );
    }
    const [c, fetched] = await Promise.all([
      loadChat(ctx, a.chat_id),
      fetchPage(
        ctx,
        a.chat_id,
        { before: a.before_seq, after: a.after_seq, around: a.around_seq },
        a.limit,
      ),
    ]);
    const chats = [c, ...(await chatsByIds(ctx, forwardChatIds(fetched, [c.id])))];
    const o = await viewOptions(ctx, [fetched, { peer_id: c.peer_id }], { chats });
    const views = fetched.map((m) => messageView(m, o));
    // Длинные сообщения: берём, сколько помещается, от места запроса — остальное по курсорам.
    const anchor =
      a.after_seq !== undefined
        ? 0
        : a.around_seq !== undefined
          ? Math.max(
              0,
              fetched.findIndex((m) => m.seq >= (a.around_seq as number)),
            )
          : fetched.length - 1;
    const { from, to } = budgetWindow(views.map(jsonSize), anchor, MESSAGES_BUDGET);
    const messages = views.slice(from, to);
    const first = messages[0]?.seq;
    const last = messages[messages.length - 1]?.seq;
    return {
      chat: { id: c.id, type: chatType(c), title: chatName(c, chats, o.names) },
      last_read_seq: c.last_read_seq,
      last_seq: c.last_seq,
      // Курсоры — до сообщений: длинный ответ клиент может обрезать с конца.
      has_older: first && first > 1 ? `есть: before_seq = ${first}` : undefined,
      has_newer: last && last < c.last_seq ? `есть: after_seq = ${last}` : undefined,
      shortened:
        messages.length < views.length
          ? `показано ${messages.length} из ${views.length} сообщений страницы — длинные тексты; остальные — по has_older / has_newer`
          : undefined,
      url: chatUrl(ctx, c.id),
      messages,
    };
  },
});

const message = defineTool({
  name: "chats_message",
  section: "chats",
  title: "Сообщение подробно",
  description: `Одно сообщение чата со всеми подробностями: текст целиком, кто какую реакцию поставил, кто как
    голосовал в опросе (у неанонимного), кто из участников уже прочитал (read_by — дочитали до него), а у поста
    канала — кто отметил «Прочитал» и кто ещё нет (confirm_list; виден автору поста, владельцу и админам канала).`,
  input: { chat_id: zChat(), seq: zSeq() },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    const [c, forwarded, receipts, acks] = await Promise.all([
      loadChat(ctx, a.chat_id),
      chatsByIds(ctx, forwardChatIds([m], [a.chat_id])),
      m.kind === "text" && !m.deleted
        ? ctx.rpc<{ read: string[]; total: number }>("chat_read_receipts", { p_message: m.id })
        : null,
      m.ack
        ? ctx
            .rpc<{
              acked: { user_id: string; at: string }[];
              pending: string[];
              reminded_at: string | null;
            }>("chat_ack_list", { p_message: m.id })
            // Список видят автор и админы — остальным остаётся счётчик read_confirm.
            .catch(() => null)
        : null,
    ]);
    const chats = [c, ...forwarded];
    const o = await viewOptions(
      ctx,
      [m, { peer_id: c.peer_id }, acks?.acked, { users: receipts?.read }, { users: acks?.pending }],
      {
        chats,
        detailed: true,
      },
    );
    const name = (id: string) => o.names[id] ?? "Сотрудник";
    return {
      chat: { id: c.id, type: chatType(c), title: chatName(c, chats, o.names) },
      ...messageView(m, o),
      read_by: receipts
        ? {
            count: receipts.read.length,
            of: Number(receipts.total),
            people: receipts.read.map(name),
          }
        : undefined,
      confirm_list: acks
        ? {
            confirmed: acks.acked.map((x) => ({ name: name(x.user_id), at: zonedIso(x.at, o.tz) })),
            not_yet: acks.pending.map(name),
            reminded_at: zonedIso(acks.reminded_at, o.tz),
          }
        : undefined,
      url: chatUrl(ctx, c.id, m.seq),
    };
  },
});

const pinned = defineTool({
  name: "chats_pinned",
  section: "chats",
  title: "Закреплённые сообщения",
  description: `Закреплённые сообщения чата, от новых к старым — обычно там самое важное: правила, ссылки,
    объявления. Формат сообщений — как в chats_history; длинный текст обрезан — целиком его отдаёт chats_message.
    Следующая страница — offset = next_offset.`,
  input: {
    chat_id: zChat(),
    limit: zLimit(50, 20),
    offset: z.number().int().min(0).default(0).describe("Сколько закреплённых пропустить"),
  },
  async run(a, ctx) {
    const rows = (await ctx.rpc<ChatMessage[] | null>("chat_pinned", { p_chat: a.chat_id })) ?? [];
    const part = rows
      .slice(a.offset, a.offset + a.limit)
      .map((m) => ({ ...m, seq: Number(m.seq) }));
    const o = await viewOptions(ctx, part, { clip: PINNED_CLIP, clipHint: "chats_message" });
    const views = part.map((m) => messageView(m, o));
    const { to } = budgetWindow(views.map(jsonSize), 0, MESSAGES_BUDGET);
    const shown = a.offset + to;
    return {
      total: rows.length,
      next_offset: shown < rows.length ? shown : undefined,
      pinned: views.slice(0, to),
    };
  },
});

const search = defineTool({
  name: "chats_search",
  section: "chats",
  title: "Поиск по сообщениям",
  description: `Ищет сообщения по словам во всех чатах сотрудника (и в темах групп) или в одном чате — от новых к
    старым. Русская морфология и начало слова: «отчёт» найдёт «отчёты», «отчётом»; «каз» найдёт «Казань». Все слова
    запроса должны быть в одном сообщении — для разных формулировок делайте несколько запросов по одному-двум
    словам. Ищет и по именам файлов. В ответе: чат, seq, автор, время, фрагмент с найденным в **звёздочках**. Контекст
    находки — chats_history с around_seq. Не больше 200 находок за вызов: для длинной истории сужайте запрос или
    ищите по чатам.`,
  input: {
    query: z.string().min(1).max(200).describe("Слова для поиска"),
    chat_id: zChat(" — искать только в этом чате (тема группы — отдельный чат)").optional(),
    limit: zLimit(200, 30),
  },
  async run(a, ctx) {
    const hits = await ctx.rpc<ChatSearchHit[] | null>("chat_search", {
      p_query: a.query,
      p_chat: a.chat_id ?? null,
      p_limit: a.limit,
    });
    const rows = hits ?? [];
    // Названия — только чатов с находками.
    const chats = await chatsByIds(
      ctx,
      rows.map((h) => h.chat_id),
    );
    const [names, tz] = await Promise.all([
      ctx.people(
        peopleIds(
          rows,
          chats.map((c) => ({ peer_id: c.peer_id })),
        ),
      ),
      ctx.timeZone(),
    ]);
    const byId = new Map(chats.map((c) => [c.id, c]));
    return {
      found: rows.length,
      more:
        rows.length >= a.limit
          ? "возможно, есть ещё — увеличьте limit или сузьте запрос"
          : undefined,
      hits: rows.map((h) => {
        const c = byId.get(h.chat_id);
        return {
          chat_id: h.chat_id,
          chat: c ? chatName(c, chats, names) : undefined,
          seq: Number(h.seq),
          author: h.author_id ? (names[h.author_id] ?? "Сотрудник") : undefined,
          mine: h.author_id === ctx.userId || undefined,
          at: zonedIso(h.created_at, tz),
          snippet: h.snippet.replace(/⟦/g, "**").replace(/⟧/g, "**"),
          has_files: h.has_files || undefined,
          url: chatUrl(ctx, h.chat_id, Number(h.seq)),
        };
      }),
    };
  },
});

const unread = defineTool({
  name: "chats_unread",
  section: "chats",
  title: "Что нового в чатах",
  description: `Непрочитанное по всем чатам одним вызовом: чаты (и темы групп — «Группа › Тема») с новыми чужими
    сообщениями — сначала с упоминаниями сотрудника, затем самые свежие — и сами непрочитанные сообщения, первые
    messages_per_chat в каждом чате (длинные тексты обрезаны). Остальное — chats_history с after_seq. Ничего не
    отмечает прочитанным: после пересказа сотруднику чаты остаются непрочитанными, пока он сам не попросит
    отметить (chats_mark_read).`,
  input: {
    messages_per_chat: z
      .number()
      .int()
      .min(0)
      .max(30)
      .default(10)
      .describe("Сколько непрочитанных сообщений каждого чата вернуть (0 — только счётчики)"),
    include_muted: z.boolean().default(true).describe("Вместе с чатами без звука"),
    limit: zLimit(50, 15),
  },
  async run(a, ctx) {
    const chats = await loadChats(ctx);
    const fresh = chats
      .filter((c) => c.unread > 0 && (a.include_muted || !isMuted(c)))
      .sort(
        (x, y) =>
          Number(y.mentions > 0) - Number(x.mentions > 0) ||
          (y.last_message_at ?? "").localeCompare(x.last_message_at ?? ""),
      );
    const page = fresh.slice(0, a.limit);
    const pages =
      a.messages_per_chat > 0
        ? await pooled(page, RPC_POOL, (c) =>
            fetchPage(ctx, c.id, { after: c.last_read_seq }, a.messages_per_chat),
          )
        : page.map(() => [] as ChatMessage[]);
    const o = await viewOptions(ctx, [page.map((c) => ({ peer_id: c.peer_id })), pages], {
      chats,
      clip: 1500,
    });
    // Общий бюджет ответа: чаты идут по важности, последним сообщения достаются, пока есть место.
    let left = MESSAGES_BUDGET;
    return {
      chats_with_unread: fresh.length,
      more_chats: fresh.length > page.length ? fresh.length - page.length : undefined,
      chats: page.map((c, i) => {
        const views = pages[i].map((m) => messageView(m, o));
        const fit = left > 0 ? budgetWindow(views.map(jsonSize), 0, left).to : 0;
        const messages = views.slice(0, fit);
        left -= messages.reduce((sum, m) => sum + jsonSize(m), 0);
        const last = messages[messages.length - 1]?.seq ?? c.last_read_seq;
        return {
          id: c.id,
          type: chatType(c),
          title: chatName(c, chats, o.names),
          unread: c.unread >= 100 ? "100+" : c.unread,
          mentions: c.mentions || undefined,
          muted: isMuted(c) || undefined,
          last_read_seq: c.last_read_seq,
          more: last < c.last_seq ? `есть ещё: chats_history, after_seq = ${last}` : undefined,
          messages,
        };
      }),
    };
  },
});

const files = defineTool({
  name: "chats_files",
  section: "chats",
  title: "Файлы и ссылки чата",
  description: `Что прикладывали в чате, от новых к старым: files — документы и голосовые, media — фото и видео,
    links — ссылки из текста сообщений. В строке — seq сообщения (открыть его — chats_history с around_seq), автор,
    время. Сами файлы агенту недоступны — только названия; сотрудник откроет их в портале.`,
  input: {
    chat_id: zChat(),
    kind: z.enum(["files", "media", "links"]).default("files").describe("Что показать"),
    before_seq: zSeq("Для files и media: приложенное раньше этого сообщения").optional(),
    limit: zLimit(200, 50),
  },
  async run(a, ctx) {
    type Row = { seq: number; author_id: string | null; created_at: string };
    const rows =
      a.kind === "links"
        ? ((await ctx.rpc<(Row & { url: string })[] | null>("chat_links", {
            p_chat: a.chat_id,
            p_limit: a.limit,
          })) ?? [])
        : ((await ctx.rpc<(Row & { file: Parameters<typeof fileLabel>[0] })[] | null>(
            "chat_files",
            {
              p_chat: a.chat_id,
              p_kind: a.kind,
              p_before: a.before_seq ?? null,
              p_limit: a.limit,
            },
          )) ?? []);
    const [names, tz] = await Promise.all([ctx.people(peopleIds(rows)), ctx.timeZone()]);
    const lastSeq = rows.length ? Number(rows[rows.length - 1].seq) : undefined;
    return {
      items: rows.map((r) => ({
        seq: Number(r.seq),
        author: r.author_id ? (names[r.author_id] ?? "Сотрудник") : undefined,
        at: zonedIso(r.created_at, tz),
        file: "file" in r ? fileLabel(r.file) : undefined,
        link: "url" in r ? r.url : undefined,
      })),
      more:
        a.kind !== "links" && rows.length >= a.limit && lastSeq
          ? `возможно, есть ещё: before_seq = ${lastSeq}`
          : undefined,
    };
  },
});

const folders = defineTool({
  name: "chats_folders",
  section: "chats",
  title: "Папки чатов",
  description: `Свои папки сотрудника в разделе «Чаты» (видит только он): id, название, цвет, иконка и чаты в папке. Чаты
    одной папки со счётчиками — chats_list с folder_id. Готовые папки «Личные», «Группы», «Каналы», «Проекты» — это
    chats_list с параметром type.`,
  input: {},
  async run(_a, ctx) {
    const [rows, chats] = await Promise.all([
      ctx.rpc<ChatFolder[] | null>("chat_folders_list"),
      loadChats(ctx),
    ]);
    const byId = new Map(chats.map((c) => [c.id, c]));
    const names = await ctx.people(
      (rows ?? []).flatMap((f) => (f.chat_ids ?? []).map((id) => byId.get(id)?.peer_id)),
    );
    return {
      folders: (rows ?? []).map((f) => ({
        id: f.id,
        title: f.title,
        color: f.color,
        icon: f.icon ?? undefined,
        chats: (f.chat_ids ?? []).flatMap((id) => {
          const c = byId.get(id);
          return c ? [{ id, title: chatName(c, chats, names), unread: c.unread || undefined }] : [];
        }),
      })),
    };
  },
});

export const CHAT_TOOLS: ToolDef[] = [
  list,
  get,
  history,
  message,
  pinned,
  search,
  unread,
  files,
  folders,
  ...CHAT_MESSAGE_TOOLS,
  ...CHAT_MANAGE_TOOLS,
];
