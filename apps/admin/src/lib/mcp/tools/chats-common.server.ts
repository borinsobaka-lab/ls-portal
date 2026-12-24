import { z } from "zod/v4";

import { systemText } from "@/lib/chats/content";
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

import { chatDocToMarkdown, markdownToChatDoc } from "../markdown";
import { zonedIso } from "../time";
import { collectIds, ToolError, zId, type ToolContext } from "../tool";

/**
 * «Чаты» — общее для инструментов раздела: загрузка списка чатов, вид чата и
 * сообщения для модели, поиск сообщения по номеру. Сообщение инструменты
 * называют парой «чат + seq» (номер в чате) — он же в ссылке `/chats/<чат>?m=<seq>`.
 */

export type Names = Record<string, string>;
export type { ChatMessage, ChatRow };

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

/** Чат сотрудника по id; не участник — отказ (сами данные чата база ему не отдаст). */
export function chatOf(chats: ChatRow[], chatId: string): ChatRow {
  const chat = chats.find((c) => c.id === chatId);
  if (!chat) throw new ToolError("Чат не найден или сотрудник в нём не участник [chat_forbidden]");
  return chat;
}

export function chatType(c: Pick<ChatRow, "kind" | "settings">): string {
  if (c.kind === "group") return isChannel(c) ? "channel" : "group";
  return c.kind;
}

/** Название чата: личный — имя собеседника, тема — «Группа › Тема». */
export function chatName(c: ChatRow, chats: ChatRow[], names: Names): string {
  if (c.kind === "self") return "Избранное";
  if (c.kind === "direct") return c.peer_id ? nameOf(names)(c.peer_id) : "Удалённый собеседник";
  if (c.kind === "topic") {
    const group = chats.find((g) => g.id === c.parent_id);
    return `${group?.title ?? "Группа"} › ${c.title ?? "Тема"}`;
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

const clipText = (text: string, max: number | undefined, hint: string) =>
  max && text.length > max ? `${text.slice(0, max)}…[обрезано, целиком — ${hint}]` : text;

export type ViewOptions = {
  names: Names;
  tz: string;
  me: string;
  /** Чаты сотрудника — подписать, откуда переслано. */
  chats?: ChatRow[];
  /** Обрезать длинный текст (сводки). */
  clip?: number;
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
    text: clipText(markdown, o.clip, "chats_history"),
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

/** Несколько сообщений чата по номерам — в порядке номеров. */
export async function messagesBySeq(
  ctx: ToolContext,
  chatId: string,
  seqs: number[],
): Promise<ChatMessage[]> {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const span = sorted[sorted.length - 1] - sorted[0] + 1;
  let found: ChatMessage[];
  if (span <= 200) {
    found = await fetchPage(ctx, chatId, { after: sorted[0] - 1 }, span);
  } else {
    found = [];
    for (const seq of sorted) found.push(...(await fetchPage(ctx, chatId, { after: seq - 1 }, 1)));
  }
  const bySeq = new Map(found.map((m) => [m.seq, m]));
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

/** Markdown → то, что ждёт база: документ редактора и чистый текст. */
export function chatBody(markdown: string) {
  const { doc, text } = markdownToChatDoc(markdown);
  if (!text.trim()) throw new ToolError("Пустое сообщение");
  return { content: doc, text };
}
