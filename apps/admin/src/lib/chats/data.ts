/**
 * Чаты — запросы и кэш (RPC chat_* из db/migrations/2026-11-08_chats.sql).
 *
 * - Список чатов — ["chat_list"], счётчик рейки — ["chat_unread"].
 * - Переписка открытого чата — ["chat_messages", chatId]: окно сообщений по
 *   возрастанию seq (последние 50, по прокрутке вверх — старше). Новые
 *   дозапрашиваются «после последнего seq» — пропусков не бывает.
 * - Живое обновление — Realtime (lib/chats/realtime.ts): событие {type,
 *   chat_id, seq} → дозапрос. Нет соединения — опрос: список раз в 10 с,
 *   открытый чат — раз в 4 с. С соединением опрос списка — страховка раз в
 *   5 минут. Счётчик рейки — из общего запроса счётчиков каркаса
 *   (lib/shell/counts.ts).
 */
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import { playSound } from "@/lib/sounds";
import { LIVE_GUARD_MS } from "@/lib/shell/batch";
import { refreshShellSoon, useShellPart, type ChatUnread } from "@/lib/shell/counts";
import { isRealtimeConnected, useRealtimeConnected } from "./realtime-state";
import type {
  ChatDoc,
  ChatFolder,
  ChatMember,
  ChatMessage,
  ChatRow,
  ChatScheduled,
  ChatSearchHit,
  ChatSource,
} from "./types";
import {
  CHAT_PAGE,
  isLocal,
  lastSeqOf,
  merge,
  withMessages,
  withNewerPage,
  type ChatWindow,
  type LocalMessage,
} from "./window";

const PAGE = CHAT_PAGE;

const rpc = async <T>(fn: string, args?: Record<string, unknown>) =>
  unwrap<T>(supabase.rpc(fn, args));

// ---- Список и счётчики -----------------------------------------------------

export const chatListQuery = queryOptions({
  queryKey: ["chat_list"],
  queryFn: async () =>
    ((await rpc<ChatRow[] | null>("chat_list")) ?? []).map((c) => ({
      ...c,
      // bigint из базы — числами (сравнения seq).
      last_seq: Number(c.last_seq),
      last_read_seq: Number(c.last_read_seq),
      member_count: Number(c.member_count),
    })),
  meta: { errorMessage: "Не удалось загрузить чаты" },
});

export function useChatList() {
  const live = useRealtimeConnected();
  return useQuery({
    ...chatListQuery,
    // С Realtime список обновляют события; опрос — редкая страховка.
    refetchInterval: live ? LIVE_GUARD_MS : 10_000,
    // Без Realtime вкладка, вернувшись из фона, не ждёт следующего шага опроса.
    refetchOnWindowFocus: !live,
  });
}

export type { ChatUnread };

/** Непрочитанные чаты для рейки — часть общего запроса счётчиков каркаса. */
export function useChatUnread(enabled = true): ChatUnread {
  return useShellPart("chats", enabled).data ?? { chats: 0, muted: 0 };
}

export const chatFoldersQuery = queryOptions({
  queryKey: ["chat_folders"],
  queryFn: async () => (await rpc<ChatFolder[] | null>("chat_folders_list")) ?? [],
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить папки" },
});

export function chatMembersQuery(chatId: string) {
  return queryOptions({
    queryKey: ["chat_members", chatId],
    queryFn: async () =>
      (await rpc<ChatMember[] | null>("chat_members_list", { p_chat: chatId })) ?? [],
    staleTime: 30_000,
  });
}

export function chatPinnedQuery(chatId: string) {
  return queryOptions({
    queryKey: ["chat_pinned", chatId],
    queryFn: async () =>
      ((await rpc<ChatMessage[] | null>("chat_pinned", { p_chat: chatId })) ?? []).map(normalize),
    staleTime: 60_000,
  });
}

// ---- Переписка ---------------------------------------------------------------

export { isLocal, type ChatWindow, type LocalMessage };

const normalize = (m: ChatMessage): ChatMessage => ({
  ...m,
  seq: Number(m.seq),
  attachments: m.attachments ?? [],
  reactions: m.reactions ?? [],
  mentions: m.mentions ?? [],
  reply: m.reply ? { ...m.reply, seq: Number(m.reply.seq) } : null,
  forward: m.forward ? { ...m.forward, seq: Number(m.forward.seq) } : null,
});

async function fetchPage(
  chatId: string,
  args: { before?: number; after?: number; around?: number },
  limit: number = PAGE,
) {
  const rows = await rpc<ChatMessage[] | null>("chat_messages_page", {
    p_chat: chatId,
    p_before: args.before ?? null,
    p_after: args.after ?? null,
    p_around: args.around ?? null,
    p_limit: limit,
  });
  return (rows ?? []).map(normalize);
}

export const messagesKey = (chatId: string) => ["chat_messages", chatId] as const;

/** Первое окно: последние сообщения или вокруг нужного seq. */
export function chatWindowQuery(chatId: string, around: number | null) {
  return queryOptions({
    queryKey: messagesKey(chatId),
    queryFn: async (): Promise<ChatWindow> => {
      const messages = await fetchPage(chatId, around ? { around } : {});
      // Окно «вокруг»: база отдаёт до половины страницы от нужного сообщения
      // и новее. Пришло меньше — новее ничего нет; иначе спрашиваем одно
      // сообщение после последнего, а не целую страницу.
      const fromTarget = around ? messages.filter((m) => m.seq >= around).length : 0;
      const hasNewer =
        around && fromTarget >= PAGE - Math.floor(PAGE / 2)
          ? (await fetchPage(chatId, { after: messages.at(-1)?.seq ?? 0 }, 1)).length > 0
          : false;
      return { messages, hasOlder: messages.length > 0 && messages[0].seq > 1, hasNewer };
    },
    staleTime: Infinity,
    gcTime: 10 * 60_000,
  });
}

/** Старше первого загруженного. Возвращает, сколько пришло. */
export async function loadOlder(qc: QueryClient, chatId: string): Promise<number> {
  const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
  const first = win?.messages[0]?.seq;
  if (!win || !first || !win.hasOlder) return 0;
  const older = await fetchPage(chatId, { before: first });
  qc.setQueryData<ChatWindow>(messagesKey(chatId), (w) =>
    w
      ? {
          ...w,
          messages: merge(w.messages, older),
          hasOlder: older.length === PAGE && older[0].seq > 1,
        }
      : w,
  );
  return older.length;
}

/** Сколько страниц подряд догонять после обрыва связи. */
const CATCH_UP_PAGES = 20;

/**
 * Новее последнего загруженного (событие, опрос, восстановленная связь).
 * Окно открыто «вокруг» старого сообщения — не трогаем: туда страницы
 * добавляет прокрутка (`loadNextPage`), а к последним ведёт «вниз»
 * (`openLatest`). Раньше каждое новое сообщение скачивало всю переписку
 * между ними.
 */
export async function loadNewer(qc: QueryClient, chatId: string): Promise<void> {
  for (let i = 0; i < CATCH_UP_PAGES; i++) {
    const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
    if (!win || (i === 0 && win.hasNewer)) return;
    await loadNextPage(qc, chatId);
    if (!qc.getQueryData<ChatWindow>(messagesKey(chatId))?.hasNewer) return;
  }
}

/** Одна страница новее последнего загруженного — долистали окно «вокруг» до низа. */
export async function loadNextPage(qc: QueryClient, chatId: string): Promise<void> {
  const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
  if (!win) return;
  const after = lastSeqOf(win);
  const page = await fetchPage(chatId, { after });
  qc.setQueryData<ChatWindow>(messagesKey(chatId), (w) => {
    if (!w) return w;
    // Пока шёл запрос, окно сменилось или ушло дальше — «есть ли ещё» решает
    // не этот ответ.
    return lastSeqOf(w) === after ? withNewerPage(w, page) : withMessages(w, page);
  });
}

/** Окно последних сообщений вместо открытого «вокруг» старого. */
export function openLatest(qc: QueryClient, chatId: string) {
  return qc.fetchQuery({ ...chatWindowQuery(chatId, null), staleTime: 0 });
}

/** Своё новое сообщение — к последним: из старого места чата его не видно. */
async function leaveOldPlace(qc: QueryClient, chatId: string) {
  if (!qc.getQueryData<ChatWindow>(messagesKey(chatId))?.hasNewer) return;
  // Сбой сети — сообщение всё равно отправляем; окно останется прежним.
  await openLatest(qc, chatId).catch(() => {});
}

/** Обновить одно сообщение (правка, реакция, удаление, закреп). */
export async function refreshMessage(qc: QueryClient, chatId: string, seq: number) {
  const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
  if (!win || !win.messages.some((m) => m.seq === seq)) return;
  // Нужно одно сообщение — одно и просим (раньше — страницу из 50).
  const [m] = await fetchPage(chatId, { after: seq - 1 }, 1);
  if (m && m.seq === seq) putMessage(qc, m);
}

/** Окно целиком заново (опрос без Realtime: правки и реакции). */
export async function refreshWindowTail(qc: QueryClient, chatId: string) {
  const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
  if (!win || win.messages.length === 0) return;
  const tail = await fetchPage(chatId, {});
  qc.setQueryData<ChatWindow>(messagesKey(chatId), (w) => (w ? withMessages(w, tail) : w));
}

function putMessage(qc: QueryClient, m: ChatMessage) {
  qc.setQueryData<ChatWindow>(messagesKey(m.chat_id), (w) => (w ? withMessages(w, [m]) : w));
}

// ---- Отправка с черновым сообщением -------------------------------------------

export type SendInput = {
  chatId: string;
  content: ChatDoc | null;
  text: string;
  replyTo: ChatMessage | null;
  attachments: ChatMessage["attachments"];
  authorId: string;
};

function localSeq(win: ChatWindow | undefined) {
  return (win?.messages.at(-1)?.seq ?? 0) + 0.001;
}

export async function sendMessage(
  qc: QueryClient,
  input: SendInput,
  clientId: string = crypto.randomUUID(),
) {
  // Звук отправки — сразу, вместе с сообщением на экране.
  void playSound("send");
  await leaveOldPlace(qc, input.chatId);
  const key = messagesKey(input.chatId);
  const local: LocalMessage = {
    id: `local:${clientId}`,
    clientId,
    local: "sending",
    chat_id: input.chatId,
    seq: localSeq(qc.getQueryData<ChatWindow>(key)),
    author_id: input.authorId,
    kind: "text",
    content: input.content,
    text: input.text,
    attachments: input.attachments,
    mentions: [],
    mention_all: false,
    forward: null,
    reply: input.replyTo
      ? {
          seq: input.replyTo.seq,
          author_id: input.replyTo.author_id,
          text: input.replyTo.text.slice(0, 200),
          files: input.replyTo.attachments.length,
          deleted: false,
        }
      : null,
    reactions: [],
    pinned: false,
    created_at: new Date().toISOString(),
    edited_at: null,
    deleted: false,
  };
  qc.setQueryData<ChatWindow>(key, (w) =>
    w
      ? { ...w, messages: [...w.messages.filter((m) => m.id !== local.id), local] }
      : { messages: [local], hasOlder: false, hasNewer: false },
  );
  try {
    const sent = normalize(
      await rpc<ChatMessage>("chat_send", {
        p_chat: input.chatId,
        p_content: input.content,
        p_text: input.text,
        p_reply_to: input.replyTo?.seq ?? null,
        p_attachments: input.attachments,
        p_client_id: clientId,
      }),
    );
    qc.setQueryData<ChatWindow>(key, (w) =>
      w ? withMessages({ ...w, messages: w.messages.filter((m) => m.id !== local.id) }, [sent]) : w,
    );
    // С Realtime список обновит событие этого же сообщения (пачкой за 400 мс) —
    // второй запрос списка не нужен.
    if (!isRealtimeConnected()) void qc.invalidateQueries({ queryKey: ["chat_list"] });
    return sent;
  } catch (e) {
    qc.setQueryData<ChatWindow>(key, (w) =>
      w
        ? {
            ...w,
            messages: w.messages.map((m) =>
              m.id === local.id ? ({ ...local, local: "failed" } as LocalMessage) : m,
            ),
          }
        : w,
    );
    throw e;
  }
}

/** Повторить неотправленное (тот же client_id — база не задвоит). */
export function retryMessage(qc: QueryClient, m: LocalMessage, authorId: string) {
  return sendMessage(
    qc,
    {
      chatId: m.chat_id,
      content: m.content as ChatDoc | null,
      text: m.text,
      replyTo: null,
      attachments: m.attachments,
      authorId,
    },
    m.clientId,
  );
}

export function dropLocal(qc: QueryClient, m: LocalMessage) {
  qc.setQueryData<ChatWindow>(messagesKey(m.chat_id), (w) =>
    w ? { ...w, messages: w.messages.filter((x) => x.id !== m.id) } : w,
  );
}

// ---- Прочие действия ------------------------------------------------------------

export async function editMessage(qc: QueryClient, id: string, content: ChatDoc, text: string) {
  putMessage(
    qc,
    normalize(
      await rpc<ChatMessage>("chat_edit", { p_message: id, p_content: content, p_text: text }),
    ),
  );
  // Превью в списке чатов: с Realtime его обновит событие этой же правки.
  if (!isRealtimeConnected()) void qc.invalidateQueries({ queryKey: ["chat_list"] });
}

export async function deleteMessage(qc: QueryClient, m: ChatMessage) {
  await rpc("chat_delete_message", { p_message: m.id });
  await refreshMessage(qc, m.chat_id, m.seq);
  void qc.invalidateQueries({ queryKey: ["chat_list"] });
  void qc.invalidateQueries({ queryKey: ["chat_pinned", m.chat_id] });
}

export async function toggleReaction(qc: QueryClient, m: ChatMessage, emoji: string, me: string) {
  const had = m.reactions.find((r) => r.emoji === emoji)?.mine ?? false;
  // Сразу на экране, ответ базы — поправит.
  const reactions = had
    ? m.reactions
        .map((r) =>
          r.emoji === emoji
            ? { ...r, count: r.count - 1, mine: false, users: r.users.filter((u) => u !== me) }
            : r,
        )
        .filter((r) => r.count > 0)
    : m.reactions.some((r) => r.emoji === emoji)
      ? m.reactions.map((r) =>
          r.emoji === emoji ? { ...r, count: r.count + 1, mine: true, users: [...r.users, me] } : r,
        )
      : [...m.reactions, { emoji, count: 1, mine: true, users: [me] }];
  putMessage(qc, { ...m, reactions });
  try {
    putMessage(
      qc,
      normalize(
        await rpc<ChatMessage>("chat_react", { p_message: m.id, p_emoji: emoji, p_on: !had }),
      ),
    );
  } catch (e) {
    putMessage(qc, m);
    throw e;
  }
}

export async function pinMessage(qc: QueryClient, m: ChatMessage, on: boolean) {
  await rpc("chat_pin", { p_message: m.id, p_on: on });
  await refreshMessage(qc, m.chat_id, m.seq);
  await qc.invalidateQueries({ queryKey: ["chat_pinned", m.chat_id] });
}

/** Прочитано до seq (не назад). Список и счётчики — сразу. */
export async function markRead(qc: QueryClient, chatId: string, seq: number) {
  const list = qc.getQueryData<ChatRow[]>(chatListQuery.queryKey);
  const row = list?.find((c) => c.id === chatId);
  if (row && row.last_read_seq >= seq) return;
  qc.setQueryData<ChatRow[]>(chatListQuery.queryKey, (rows) =>
    rows?.map((c) =>
      c.id === chatId
        ? {
            ...c,
            last_read_seq: Math.max(c.last_read_seq, seq),
            unread: seq >= c.last_seq ? 0 : c.unread,
            mentions: seq >= c.last_seq ? 0 : c.mentions,
          }
        : c,
    ),
  );
  await rpc("chat_mark_read", { p_chat: chatId, p_seq: seq });
  // База гасит уведомления чата, только когда он дочитан до конца. Тогда
  // обновляем и счётчик уведомлений; ленту лишь помечаем устаревшей —
  // перезапросится, когда её откроют. Счётчики — общей пачкой каркаса: с
  // событием входящего сообщения это один запрос, а не два.
  const done = !row || seq >= row.last_seq;
  refreshShellSoon(qc, done ? ["chats", "notifications"] : ["chats"]);
  if (done) void qc.invalidateQueries({ queryKey: ["notif_items", "feed"], refetchType: "none" });
}

/**
 * Событие «прочитано» из Realtime ({user_id, seq}): правим кэш на месте, без
 * запросов. Возвращает false, если своего чтения в кэше списка ещё не было и
 * счётчики надо перезапросить (читали в другой вкладке или на телефоне).
 */
export function applyReadEvent(
  qc: QueryClient,
  chatId: string,
  userId: string,
  seq: number,
  me: string | null,
): boolean {
  qc.setQueryData<ChatMember[]>(chatMembersQuery(chatId).queryKey, (members) => {
    const at = members?.findIndex((m) => m.user_id === userId) ?? -1;
    if (!members || at < 0 || Number(members[at].last_read_seq) >= seq) return members;
    const next = [...members];
    next[at] = { ...members[at], last_read_seq: seq };
    return next;
  });
  // Чужое чтение мою строку списка и счётчики не меняет.
  if (userId !== me) return true;
  const row = qc.getQueryData<ChatRow[]>(chatListQuery.queryKey)?.find((c) => c.id === chatId);
  // Эта вкладка уже отметила сама (markRead) и чат дочитан — менять нечего.
  // Дочитан не до конца — число непрочитанных знает только база.
  return !!row && row.last_read_seq >= seq && row.unread === 0;
}

/** Открытие чата по прямой ссылке: переписка, участники и закреплённые — сразу. */
export function prefetchChat(qc: QueryClient, chatId: string, around: number | null) {
  void qc.prefetchQuery(chatWindowQuery(chatId, around));
  void qc.prefetchQuery(chatMembersQuery(chatId));
  void qc.prefetchQuery(chatPinnedQuery(chatId));
}

export async function markAllRead(qc: QueryClient, chatIds: string[]) {
  await rpc("chat_mark_all_read", { p_chats: chatIds });
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["chat_list"] }),
    qc.invalidateQueries({ queryKey: ["chat_unread"] }),
    qc.invalidateQueries({ queryKey: ["notif_items"] }),
  ]);
}

export const openDirect = (userId: string) => rpc<string>("chat_open_direct", { p_user: userId });
export const createGroup = (title: string, members: string[], description?: string) =>
  rpc<string>("chat_create_group", {
    p_title: title,
    p_members: members,
    p_description: description ?? null,
  });

// ---- Каналы и состав из оргструктуры (2026-11-08_zzzzz_chat_channels.sql) ----------

/** Что человек может привязать: всю компанию (announce) и эти подразделения. */
const chatSourceOptionsQuery = queryOptions({
  queryKey: ["chat_source_options"],
  queryFn: () => rpc<{ announce: boolean; units: string[] }>("chat_source_options"),
  staleTime: 5 * 60_000,
});

/** Можно ли человеку привязывать состав: вся компания или хоть одно подразделение. */
export function useSourceOptions() {
  const { data } = useQuery(chatSourceOptionsQuery);
  return {
    announce: !!data?.announce,
    units: data?.units ?? [],
    any: !!data?.announce || (data?.units.length ?? 0) > 0,
  };
}

export const chatSourcesQuery = (chatId: string) =>
  queryOptions({
    queryKey: ["chat_sources", chatId],
    queryFn: () =>
      rpc<{ sources: ChatSource[]; can_edit: boolean }>("chat_sources_get", { p_chat: chatId }),
    staleTime: 30_000,
  });

/** Картинка группы или канала: путь из `uploadChatPhoto` или null — убрать. */
export const setChatPhoto = (chatId: string, path: string | null) =>
  rpc<void>("chat_update", { p_chat: chatId, p: { photo: path } });

export const createChatEx = (p: {
  title: string;
  description?: string;
  channel?: boolean;
  members: string[];
  sources: ChatSource[];
}) => rpc<string>("chat_create_ex", { p });

export async function saveChatSources(qc: QueryClient, chatId: string, sources: ChatSource[]) {
  await rpc("chat_sources_save", { p_chat: chatId, p_sources: sources });
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["chat_sources", chatId] }),
    qc.invalidateQueries({ queryKey: ["chat_members", chatId] }),
    qc.invalidateQueries({ queryKey: ["chat_list"] }),
  ]);
}

/** «Прочитал» у поста канала — сразу в переписке. */
export async function ackMessage(qc: QueryClient, m: ChatMessage) {
  putMessage(qc, normalize(await rpc<ChatMessage>("chat_ack", { p_message: m.id })));
  void qc.invalidateQueries({ queryKey: ["chat_list"] });
  void qc.invalidateQueries({ queryKey: ["chat_unread"] });
}

export type AckList = {
  acked: { user_id: string; at: string }[];
  pending: string[];
  reminded_at: string | null;
};

export const ackListQuery = (messageId: string) =>
  queryOptions({
    queryKey: ["chat_acks", messageId],
    queryFn: () => rpc<AckList>("chat_ack_list", { p_message: messageId }),
  });

export const remindAck = (messageId: string) =>
  rpc<number>("chat_ack_remind", { p_message: messageId });

// ---- Отложенные и опросы (2026-11-08_zzzzzz_chat_scheduled_polls.sql) --------------

export const scheduledQuery = (chatId: string) =>
  queryOptions({
    queryKey: ["chat_scheduled", chatId],
    queryFn: async () =>
      (await rpc<ChatScheduled[] | null>("chat_scheduled_list", { p_chat: chatId })) ?? [],
    staleTime: 30_000,
  });

const invalidateScheduled = (qc: QueryClient, chatId: string) =>
  qc.invalidateQueries({ queryKey: ["chat_scheduled", chatId] });

export async function scheduleMessage(
  qc: QueryClient,
  chatId: string,
  msg: { content: ChatDoc | null; text: string; attachments: unknown[]; replyTo?: number | null },
  at: Date,
) {
  await rpc("chat_schedule", {
    p_chat: chatId,
    p_content: msg.content,
    p_text: msg.text,
    p_send_at: at.toISOString(),
    p_reply_to: msg.replyTo ?? null,
    p_attachments: msg.attachments,
  });
  await invalidateScheduled(qc, chatId);
}

export async function rescheduleMessage(qc: QueryClient, s: ChatScheduled, at: Date) {
  await rpc("chat_scheduled_reschedule", { p_id: s.id, p_send_at: at.toISOString() });
  await invalidateScheduled(qc, s.chat_id);
}

export async function deleteScheduled(qc: QueryClient, s: ChatScheduled) {
  await rpc("chat_scheduled_delete", { p_id: s.id });
  await invalidateScheduled(qc, s.chat_id);
}

export async function sendScheduledNow(qc: QueryClient, s: ChatScheduled) {
  try {
    await rpc("chat_scheduled_send_now", { p_id: s.id });
  } finally {
    await invalidateScheduled(qc, s.chat_id);
  }
  await leaveOldPlace(qc, s.chat_id);
  await loadNewer(qc, s.chat_id);
}

export async function createPoll(
  qc: QueryClient,
  chatId: string,
  p: { question: string; options: string[]; multiple: boolean; anonymous: boolean },
) {
  const m = await rpc<ChatMessage>("chat_poll_create", {
    p_chat: chatId,
    p_question: p.question,
    p_options: p.options,
    p_multiple: p.multiple,
    p_anonymous: p.anonymous,
    p_client_id: crypto.randomUUID(),
  });
  await leaveOldPlace(qc, chatId);
  putMessage(qc, normalize(m));
  void qc.invalidateQueries({ queryKey: ["chat_list"] });
}

export async function votePoll(qc: QueryClient, m: ChatMessage, options: string[]) {
  putMessage(
    qc,
    normalize(await rpc<ChatMessage>("chat_poll_vote", { p_message: m.id, p_options: options })),
  );
}

export async function closePoll(qc: QueryClient, m: ChatMessage) {
  putMessage(qc, normalize(await rpc<ChatMessage>("chat_poll_close", { p_message: m.id })));
}

// ---- Темы в группах (2026-11-08_zzzzzzzzzzzzz_chat_topics.sql) ---------------

const refreshChats = (qc: QueryClient) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ["chat_list"] }),
    qc.invalidateQueries({ queryKey: ["chat_unread"] }),
  ]);

export async function setTopicsEnabled(
  qc: QueryClient,
  chatId: string,
  on: boolean,
  create?: "admins" | "all",
) {
  await rpc("chat_topics_enable", { p_chat: chatId, p_on: on, p_create: create ?? null });
  await refreshChats(qc);
}

export async function createTopic(qc: QueryClient, chatId: string, title: string, color: string) {
  const id = await rpc<string>("chat_topic_create", {
    p_chat: chatId,
    p_title: title,
    p_color: color,
  });
  await refreshChats(qc);
  return id as string;
}

export async function updateTopic(
  qc: QueryClient,
  topicId: string,
  p: { title?: string; color?: string; closed?: boolean },
) {
  await rpc("chat_topic_update", { p_topic: topicId, p });
  await refreshChats(qc);
}

export async function deleteTopic(qc: QueryClient, topicId: string) {
  await rpc("chat_topic_delete", { p_topic: topicId });
  await refreshChats(qc);
}

export async function searchMessages(query: string, chatId?: string) {
  return (
    (await rpc<ChatSearchHit[] | null>("chat_search", {
      p_query: query,
      p_chat: chatId ?? null,
      p_limit: 50,
    })) ?? []
  ).map((h) => ({ ...h, seq: Number(h.seq) }));
}

export { rpc as chatRpc };

/** Ошибки базы — по-русски. */
export function chatErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const map: Record<string, string> = {
    chat_forbidden: "Нет доступа к этому чату",
    chat_peer_closed: "Этому человеку вам нельзя писать",
    reach_message: "Этому человеку вам нельзя писать",
    chat_message_empty: "Пустое сообщение",
    chat_message_too_long: "Сообщение слишком длинное",
    chat_post_admins_only: "В этой группе пишут только администраторы",
    chat_admin_only: "Это могут только администраторы группы",
    chat_owner_only: "Это может только владелец группы",
    chat_edit_forbidden: "Изменить можно только своё сообщение",
    chat_delete_forbidden: "Удалить это сообщение нельзя",
    chat_title_invalid: "Название — от 1 до 100 символов",
    chat_photo_invalid: "Картинка не загрузилась — выберите её ещё раз",
    chat_user_unknown: "Этого человека нет на портале",
    chat_file_invalid: "Файл не подходит",
    chat_too_many_files: "Не больше 20 файлов в сообщении",
    chat_too_many_folders: "Не больше 20 папок",
    chat_folder_color_invalid: "Такого цвета нет — выберите из предложенных",
    chat_folder_title_invalid: "Название папки — до 40 символов",
    chat_too_many_reactions: "Слишком много разных реакций",
    chat_auto_member:
      "Этот участник — из подразделения или «всей компании»: состав меняется в оргструктуре",
    chat_sources_forbidden: "Привязать можно только свои подразделения (вся компания — по праву)",
    chat_sources_invalid: "Проверьте состав из оргструктуры",
    chat_ack_remind_soon: "Напоминать можно не чаще раза в час",
    chat_ack_not_needed: "У этого сообщения нет отметки «Прочитал»",
    chat_schedule_time_invalid:
      "Время отправки — не раньше чем через минуту и не позже чем через год",
    chat_schedule_too_many: "Не больше 100 отложенных сообщений",
    chat_scheduled_not_found: "Отложенное сообщение уже отправлено или удалено",
    chat_poll_invalid: "Опрос: вопрос и от 2 до 10 разных вариантов, до 100 символов",
    chat_poll_closed: "Опрос закрыт",
    chat_topic_closed: "Тема закрыта: пишут только администраторы",
    chat_topics_off: "В этой группе темы выключены",
    chat_topics_exist: "Сначала удалите темы — тогда их можно выключить",
    chat_topics_group_only: "Темы бывают только в группах, не в каналах",
    chat_topics_limit: "Не больше 100 тем в группе",
  };
  for (const [k, v] of Object.entries(map)) if (msg.includes(k)) return v;
  return msg;
}
