import { z } from "zod/v4";

import { docText, systemText } from "@/lib/chats/content";
import { isChannel } from "@/lib/chats/folders";
import { isRound } from "@/lib/chats/round";
import type {
  ChatAttachment,
  ChatMessage,
  ChatPreview,
  ChatRow,
  ChatSystem,
} from "@/lib/chats/types";
import { formatVoiceTime, isVoice } from "@/lib/chats/voice";
import { MESSENGER_LABEL } from "@/lib/messengers/types";

import { chatDocToMarkdown, markdownToChatDoc, type ChatNode } from "../markdown";
import { zonedIso } from "../time";
import { collectIds, isUuid, prune, ToolError, zId, type ToolContext } from "../tool";

/**
 * «Чаты» — общее для инструментов раздела: загрузка списка чатов, вид чата и
 * сообщения для модели, поиск сообщения по номеру. Сообщение инструменты
 * называют парой «чат + seq» (номер в чате) — он же в ссылке `/chats/<чат>?m=<seq>`.
 */

export type Names = Record<string, string>;
export type { ChatMessage, ChatRow };

/**
 * Один чат без счётчиков — то, что отдаёт `chat_brief` (и что есть в строке
 * `chat_list`): инструментам одного чата весь список не нужен.
 */
export type ChatInfo = Pick<
  ChatRow,
  | "id"
  | "kind"
  | "title"
  | "description"
  | "settings"
  | "peer_id"
  | "parent_id"
  | "member_count"
  | "my_role"
  | "notify"
  | "muted_until"
  | "pinned_at"
  | "last_seq"
  | "last_read_seq"
  | "created_at"
  | "created_by"
> & {
  /** Название группы темы (`chat_brief`). */
  parent_title?: string | null;
};

/** Сколько RPC одного вызова инструмента идут в базу одновременно. */
export const RPC_POOL = 6;
/** Бюджет сообщений в ответе (знаков JSON): с запасом до предела ответа — курсоры и шапка целы. */
export const MESSAGES_BUDGET = 45_000;
/** Больше упоминаний в одном сообщении — уже рассылка, а не обращение. */
export const MAX_MENTIONS = 20;

/** Задачи пачками: не больше `limit` одновременно, ответы — в порядке входа. */
export async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
  return out;
}

/** Размер значения в ответе инструмента (знаков JSON без пустых полей). */
export const jsonSize = (value: unknown) => (JSON.stringify(prune(value)) ?? "").length;

/**
 * Какие подряд идущие строки помещаются в бюджет: от якоря (`anchor` — индекс
 * строки, которая нужна наверняка) в обе стороны по очереди. Возвращает
 * границы `[from, to)`; якорь входит всегда, даже если один больше бюджета.
 */
export function budgetWindow(sizes: readonly number[], anchor: number, budget: number) {
  if (sizes.length === 0) return { from: 0, to: 0 };
  const at = Math.min(Math.max(anchor, 0), sizes.length - 1);
  let from = at;
  let to = at + 1;
  let used = sizes[at];
  let left = true;
  let right = true;
  let turn: "left" | "right" = "right";
  while (left || right) {
    if (turn === "right" && right) {
      if (to < sizes.length && used + sizes[to] <= budget) used += sizes[to++];
      else right = false;
    } else if (turn === "left" && left) {
      if (from > 0 && used + sizes[from - 1] <= budget) used += sizes[--from];
      else left = false;
    }
    turn = turn === "right" ? "left" : "right";
  }
  return { from, to };
}

export const zChat = (extra = "") =>
  zId(`id чата — поле id из chats_list, chats_unread или chats_search${extra}`);
export const zSeq = (what = "Номер сообщения в чате") =>
  z
    .number()
    .int()
    .positive()
    .describe(`${what} — поле seq из chats_history, chats_search, chats_unread`);
export const zText = (what: string) =>
  z
    .string()
    .min(1)
    .max(10_000)
    .describe(
      `${what} — Markdown (жирный, курсив, списки, цитата, ссылки). Упомянуть человека — [@Имя](mention:id), id из chats_get или people_find; всех участников группы — [@все](mention:all) (сработает только у владельца и админов группы)`,
    );

export const TYPE_HELP =
  "Типы чатов: direct — личная переписка, self — «Избранное» (заметки себе), group — группа, channel — канал (пишут только владелец и админы, у постов отметка «Прочитал»), project — чат проекта «Задач», topic — тема группы (отдельный чат внутри группы со своим id).";

export const chatUrl = (ctx: ToolContext, chatId: string, seq?: number | null) =>
  ctx.link(`/chats/${chatId}${seq ? `?m=${seq}` : ""}`);

const nameOf = (names: Names) => (id: string) => names[id] ?? "Сотрудник";

/** Все чаты сотрудника (темы — отдельными строками), bigint — числами. */
export async function loadChats(ctx: ToolContext): Promise<ChatRow[]> {
  const rows = (await ctx.rpc<ChatRow[] | null>("chat_list")) ?? [];
  return rows.map((c) => ({
    ...c,
    settings: c.settings ?? {},
    last_seq: Number(c.last_seq),
    last_read_seq: Number(c.last_read_seq),
    member_count: Number(c.member_count),
  }));
}

const NOT_MEMBER = "Чат не найден или сотрудник в нём не участник [chat_forbidden]";

/** Чат сотрудника по id; не участник — отказ (сами данные чата база ему не отдаст). */
export function chatOf(chats: ChatRow[], chatId: string): ChatRow {
  const chat = chats.find((c) => c.id === chatId);
  if (!chat) throw new ToolError(NOT_MEMBER);
  return chat;
}

/** Один чат сотрудника лёгким запросом (`chat_brief`) — вместо всего списка чатов. */
export async function loadChat(ctx: ToolContext, chatId: string): Promise<ChatInfo> {
  const c = await explain(ctx.rpc<ChatInfo | null>("chat_brief", { p_chat: chatId }), {
    chat_forbidden: "Чат не найден или сотрудник в нём не участник",
  });
  if (!c) throw new ToolError(NOT_MEMBER);
  return {
    ...c,
    settings: c.settings ?? {},
    last_seq: Number(c.last_seq),
    last_read_seq: Number(c.last_read_seq),
    member_count: Number(c.member_count),
  };
}

/**
 * Несколько чатов по id — подписать, откуда переслано или куда отложено. До
 * `RPC_POOL` чатов — лёгкими запросами, больше — одним списком. Чат, где
 * сотрудник не участник, пропускается.
 */
export async function chatsByIds(
  ctx: ToolContext,
  ids: Iterable<string | null | undefined>,
): Promise<ChatInfo[]> {
  const unique = [...new Set([...ids].filter(isUuid))];
  if (unique.length === 0) return [];
  if (unique.length > RPC_POOL) {
    const all = await loadChats(ctx);
    const titles = new Map(all.map((c) => [c.id, c.title]));
    return all
      .filter((c) => unique.includes(c.id))
      .map((c) => ({ ...c, parent_title: c.parent_id ? titles.get(c.parent_id) : null }));
  }
  const found = await pooled(unique, RPC_POOL, (id) => loadChat(ctx, id).catch(() => null));
  return found.filter((c): c is ChatInfo => c !== null);
}

/** Чаты, из которых переслано в этих сообщениях (кроме уже известных). */
export const forwardChatIds = (messages: readonly ChatMessage[], known: readonly string[] = []) =>
  [...new Set(messages.map((m) => m.forward?.chat_id))].filter(
    (id): id is string => !!id && !known.includes(id),
  );

export function chatType(c: Pick<ChatRow, "kind" | "settings">): string {
  if (c.kind === "group") return isChannel(c) ? "channel" : "group";
  return c.kind;
}

/** Название чата: личный — имя собеседника, тема — «Группа › Тема». */
export function chatName(c: ChatInfo, chats: readonly ChatInfo[], names: Names): string {
  if (c.kind === "self") return "Избранное";
  if (c.kind === "direct") return c.peer_id ? nameOf(names)(c.peer_id) : "Удалённый собеседник";
  if (c.kind === "topic") {
    const group = c.parent_title ?? chats.find((g) => g.id === c.parent_id)?.title;
    return `${group ?? "Группа"} › ${c.title ?? "Тема"}`;
  }
  return c.title ?? (c.kind === "project" ? "Проект" : "Группа");
}

export const isMuted = (c: Pick<ChatRow, "notify" | "muted_until">) =>
  c.notify === "none" || (!!c.muted_until && new Date(c.muted_until) > new Date());

/** Id людей, чьи имена нужны для чатов и сообщений. */
export function peopleIds(...values: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const v of values) collectIds(v, /^(author_id|peer_id|user_id|users|created_by)$/, ids);
  return ids;
}

// ---------------------------------------------------------------- сообщение

const size = (bytes: number | undefined) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
};

/** Вложение одной строкой: «голосовое 0:42», «Отчёт.pdf (application/pdf, 1,2 МБ)». */
export function fileLabel(a: ChatAttachment): string {
  if (isVoice(a)) return `голосовое ${formatVoiceTime(a.duration ?? 0)}`;
  if (isRound(a)) return `видеосообщение ${formatVoiceTime(a.duration ?? 0)}`;
  const about = [a.mime, size(a.size)].filter(Boolean).join(", ");
  return about ? `${a.name} (${about})` : a.name;
}

const clipText = (text: string, max: number | undefined, hint = "chats_history") =>
  max && text.length > max ? `${text.slice(0, max)}…[обрезано, целиком — ${hint}]` : text;

export type ViewOptions = {
  names: Names;
  tz: string;
  me: string;
  /** Чаты сотрудника — подписать, откуда переслано. */
  chats?: readonly ChatInfo[];
  /** Обрезать длинный текст (сводки). */
  clip?: number;
  /** Каким инструментом взять обрезанный текст целиком (по умолчанию chats_history). */
  clipHint?: string;
  /** Подробно: кто поставил реакции и кто как голосовал. */
  detailed?: boolean;
};

const systemOf = (m: Pick<ChatMessage, "kind" | "content">): ChatSystem | null =>
  m.kind === "system" && m.content && "system" in m.content
    ? (m.content as { system: ChatSystem }).system
    : null;

/** Сообщение для модели: компактно, с именами, временем в поясе сотрудника и текстом в Markdown. */
export function messageView(m: ChatMessage, o: ViewOptions) {
  const name = nameOf(o.names);
  const at = zonedIso(m.created_at, o.tz);
  const seq = Number(m.seq);
  if (m.kind === "system") {
    return { seq, at, system: systemText(systemOf(m), m.author_id, name) || "Служебное сообщение" };
  }
  if (m.deleted) {
    return {
      seq,
      at,
      author: m.author_id ? name(m.author_id) : undefined,
      deleted: "сообщение удалено",
    };
  }
  const markdown = chatDocToMarkdown(m.content) || m.text || "";
  const fromChat = m.forward ? o.chats?.find((c) => c.id === m.forward?.chat_id) : undefined;
  return {
    seq,
    at,
    author: m.author_id ? name(m.author_id) : undefined,
    mine: m.author_id === o.me || undefined,
    via: m.via ? `написано через ${MESSENGER_LABEL[m.via] ?? m.via}` : undefined,
    text: clipText(markdown, o.clip, o.clipHint),
    mentions_me:
      (m.author_id !== o.me && ((m.mentions ?? []).includes(o.me) || m.mention_all)) || undefined,
    reply_to: m.reply
      ? {
          seq: Number(m.reply.seq),
          author: m.reply.author_id ? name(m.reply.author_id) : undefined,
          text: m.reply.deleted
            ? "(сообщение удалено)"
            : m.reply.text.slice(0, 120) ||
              (m.reply.files ? `(вложений: ${m.reply.files})` : undefined),
        }
      : undefined,
    forwarded_from: m.forward
      ? {
          author: m.forward.author_id ? name(m.forward.author_id) : undefined,
          at: zonedIso(m.forward.created_at, o.tz),
          chat: fromChat && o.chats ? chatName(fromChat, o.chats, o.names) : undefined,
          chat_id: fromChat?.id,
          seq: fromChat ? Number(m.forward.seq) : undefined,
        }
      : undefined,
    files: (m.attachments ?? []).map(fileLabel),
    reactions: o.detailed
      ? (m.reactions ?? []).map((r) => ({ emoji: r.emoji, by: (r.users ?? []).map(name) }))
      : (m.reactions ?? []).map((r) => `${r.emoji} ${r.count}`).join(" · "),
    my_reactions: (m.reactions ?? []).filter((r) => r.mine).map((r) => r.emoji),
    poll: m.poll
      ? {
          question: m.poll.question,
          multiple: m.poll.multiple || undefined,
          anonymous: m.poll.anonymous || undefined,
          closed: m.poll.closed || undefined,
          voters: Number(m.poll.voters),
          options: m.poll.options.map((p) => ({
            id: p.id,
            text: p.text,
            votes: Number(p.count),
            mine: p.mine || undefined,
            by: o.detailed && p.users ? p.users.map(name) : undefined,
          })),
        }
      : undefined,
    // Приглашение на встречу карточкой: событие — calendar_event_get по event_id.
    meeting: m.event
      ? {
          event_id: m.event.id,
          title: m.event.title,
          start: zonedIso(m.event.start, o.tz),
          end: zonedIso(m.event.end, o.tz),
          cancelled: m.event.state === "cancelled" || undefined,
          unavailable: m.event.state === "closed" || undefined,
        }
      : undefined,
    // «Прочитал» у поста канала: сколько отметили и отметил ли сотрудник.
    read_confirm: m.ack
      ? {
          confirmed: Number(m.ack.count),
          of: Number(m.ack.total),
          mine: m.author_id === o.me ? undefined : m.ack.mine,
        }
      : undefined,
    pinned: m.pinned || undefined,
    edited: m.edited_at ? true : undefined,
  };
}

/** Превью последнего сообщения чата (строка списка). */
export function previewView(p: ChatPreview | null, at: string | null, names: Names, tz: string) {
  if (!p) return undefined;
  const name = nameOf(names);
  const text =
    p.kind === "system"
      ? systemText(p.system, p.author_id, name) || p.text
      : p.deleted
        ? "(сообщение удалено)"
        : `${p.forward ? "(переслано) " : ""}${p.text ?? ""}`;
  return {
    seq: Number(p.seq),
    at: zonedIso(at, tz),
    author: p.kind === "system" || !p.author_id ? undefined : name(p.author_id),
    text: text.length > 200 ? `${text.slice(0, 200)}…` : text,
  };
}

// ---------------------------------------------------------------- запросы

export async function fetchPage(
  ctx: ToolContext,
  chatId: string,
  args: { before?: number; after?: number; around?: number },
  limit: number,
): Promise<ChatMessage[]> {
  const rows = await ctx.rpc<ChatMessage[] | null>("chat_messages_page", {
    p_chat: chatId,
    p_before: args.before ?? null,
    p_after: args.after ?? null,
    p_around: args.around ?? null,
    p_limit: limit,
  });
  return (rows ?? []).map((m) => ({ ...m, seq: Number(m.seq) }));
}

/** Сообщение по номеру в чате (правка, реакция, закреп и т. п. — им нужен id сообщения). */
export async function messageBySeq(
  ctx: ToolContext,
  chatId: string,
  seq: number,
): Promise<ChatMessage> {
  const [m] = await fetchPage(ctx, chatId, { after: seq - 1 }, 1);
  if (!m || m.seq !== seq) throw new ToolError(`Сообщения №${seq} в этом чате нет`);
  return m;
}

/** Действие только над обычным сообщением: служебную строку и удалённое база отвергает кодом без объяснения. */
export function plainMessage(m: ChatMessage, action: string): ChatMessage {
  if (m.kind === "system") {
    throw new ToolError(`№${m.seq} — служебная строка чата, а не сообщение: ${action} нельзя`);
  }
  if (m.deleted) throw new ToolError(`Сообщение №${m.seq} удалено: ${action} нельзя`);
  return m;
}

/** Номера по возрастанию — отрезками не шире `span` (один отрезок — одна страница базы). */
export function seqRuns(seqs: readonly number[], span = 200): { from: number; count: number }[] {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const runs: { from: number; count: number }[] = [];
  for (const seq of sorted) {
    const last = runs[runs.length - 1];
    if (last && seq - last.from < span) last.count = seq - last.from + 1;
    else runs.push({ from: seq, count: 1 });
  }
  return runs;
}

/** Несколько сообщений чата по номерам — в порядке номеров. */
export async function messagesBySeq(
  ctx: ToolContext,
  chatId: string,
  seqs: number[],
): Promise<ChatMessage[]> {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  // Близкие номера — одной страницей, далёкие — отдельными, не больше RPC_POOL сразу.
  const pages = await pooled(seqRuns(sorted), RPC_POOL, (run) =>
    fetchPage(ctx, chatId, { after: run.from - 1 }, run.count),
  );
  const bySeq = new Map(pages.flat().map((m) => [m.seq, m]));
  return sorted.map((seq) => {
    const m = bySeq.get(seq);
    if (!m) throw new ToolError(`Сообщения №${seq} в этом чате нет`);
    return m;
  });
}

/** Имена для сообщений и пояс сотрудника — одним заходом. */
export async function viewOptions(
  ctx: ToolContext,
  data: unknown,
  extra: Partial<ViewOptions> = {},
): Promise<ViewOptions> {
  const [names, tz] = await Promise.all([ctx.people(peopleIds(data)), ctx.timeZone()]);
  return { names, tz, me: ctx.userId, ...extra };
}

/** Сообщение, которое вернула база после действия, — видом для модели. */
export async function sentView(ctx: ToolContext, m: ChatMessage, extra: Partial<ViewOptions> = {}) {
  const message = { ...m, seq: Number(m.seq) };
  return {
    chat_id: m.chat_id,
    ...messageView(message, await viewOptions(ctx, message, extra)),
    url: chatUrl(ctx, m.chat_id, message.seq),
  };
}

/** Чат адресата: сам чат или личная переписка с человеком (заводится, если её ещё нет). */
export async function targetChat(
  ctx: ToolContext,
  a: { chat_id?: string; user_id?: string },
): Promise<string> {
  if (!!a.chat_id === !!a.user_id) {
    throw new ToolError(
      "Укажите одно из двух: chat_id (чат) или user_id (человек — личная переписка)",
    );
  }
  if (a.chat_id) return a.chat_id;
  return ctx.rpc<string>("chat_open_direct", { p_user: a.user_id });
}

/**
 * Коды отказа базы, для которых у портала нет текста (lib/chats/errors.ts) или
 * он в этом действии сбивает с толку, — словами; остальные отказы — как есть.
 */
export async function explain<T>(run: Promise<T>, codes: Record<string, string>): Promise<T> {
  try {
    return await run;
  } catch (e) {
    if (e instanceof ToolError) {
      for (const [code, text] of Object.entries(codes)) {
        if (e.message.includes(code)) throw new ToolError(`${text} [${code}]`);
      }
    }
    throw e;
  }
}

/** Упоминания людей в документе сообщения (узлы `mention` с id человека). */
export function mentionNodes(doc: ChatNode): ChatNode[] {
  const out: ChatNode[] = [];
  const walk = (node: ChatNode) => {
    if (node.type === "mention") out.push(node);
    node.content?.forEach(walk);
  };
  walk(doc);
  return out;
}

/**
 * Подписи упоминаний — по id, а не как написал агент: «[@Директор](mention:id)»
 * показало бы участникам чужое имя у настоящего упоминания. Человека с таким
 * id нет — упоминание становится обычным текстом. Правит документ на месте.
 */
export function relabelMentions(doc: ChatNode, names: Names): void {
  for (const node of mentionNodes(doc)) {
    const id = String(node.attrs?.id ?? "").toLowerCase();
    if (id === "all") {
      node.attrs = { id: "all", label: "все" };
    } else if (names[id]) {
      node.attrs = { id, label: names[id] };
    } else {
      const label = String(node.attrs?.label ?? "");
      node.type = "text";
      node.text = `@${label}`;
      delete node.attrs;
    }
  }
}

/** Markdown → то, что ждёт база: документ редактора и чистый текст. */
export async function chatBody(ctx: ToolContext, markdown: string) {
  const { doc, text, mentions } = markdownToChatDoc(markdown);
  if (!text.trim()) throw new ToolError("Пустое сообщение");
  const nodes = mentionNodes(doc);
  if (nodes.length === 0) return { content: doc, text };
  if (nodes.length > MAX_MENTIONS) {
    throw new ToolError(
      `В сообщении ${nodes.length} упоминаний — не больше ${MAX_MENTIONS}. Всех участников группы упоминает [@все](mention:all)`,
    );
  }
  relabelMentions(doc, await ctx.people(mentions));
  // Текст сообщения (поиск, превью) — с настоящими именами, как считает портал.
  return { content: doc, text: docText(doc).trim() || text };
}
