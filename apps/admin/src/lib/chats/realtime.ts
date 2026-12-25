/**
 * Живое обновление чатов — личная тема Realtime `user:<id>` (приватный
 * канал: политика на realtime.messages пускает только в свою тему). База
 * шлёт короткое событие {type, chat_id, seq} на каждое изменение чата
 * (chat_broadcast в db/migrations/2026-11-08_chats.sql), здесь — дозапрос
 * того, что изменилось. Соединения нет (Realtime не поднят, сеть) — чаты
 * работают опросом (lib/chats/data.ts), после переподключения — дозапрос
 * всего открытого.
 */
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { RealtimeChannel } from "@supabase/supabase-js";

import { supabase } from "@/integrations/supabase/client";
import { DEV_TESTS_KEY } from "@/lib/dev/tests";
import { emitNotifEvent } from "@/lib/notifications/live";
import type { NotifLiveEvent } from "@/lib/notifications/present";
import { isShellPart, partsForNotif } from "@/lib/shell/batch";
import { refreshShell, refreshShellSoon } from "@/lib/shell/counts";
import { invalidateTaskEvent, type TaskEventPayload } from "@/lib/tasks/data";
import { invalidateCalls } from "./calls";
import {
  applyReadEvent,
  isLocal,
  loadNewer,
  messagesKey,
  refreshMessage,
  type ChatWindow,
} from "./data";
import { emitChatEvent, setRealtimeConnected, type ChatEvent } from "./realtime-state";
import type { ChatRow } from "./types";

let listTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Список — не чаще раза в 400 мс (пачка сообщений — один запрос); счётчик
 * рейки — общим запросом счётчиков каркаса (вместе с уведомлением, которое
 * приходит с тем же сообщением).
 */
function invalidateList(qc: QueryClient) {
  refreshShellSoon(qc, ["chats"]);
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    void qc.invalidateQueries({ queryKey: ["chat_list"] });
  }, 400);
}

let calendarTimer: ReturnType<typeof setTimeout> | null = null;

/** Календарь — не чаще раза в 500 мс; «Ждут ответа» — общим запросом счётчиков. */
function invalidateCalendarSoon(qc: QueryClient) {
  refreshShellSoon(qc, ["calendar"]);
  if (calendarTimer) return;
  calendarTimer = setTimeout(() => {
    calendarTimer = null;
    void qc.invalidateQueries({
      queryKey: ["cal"],
      predicate: (q) => q.queryKey[1] !== "counters",
    });
  }, 500);
}

/**
 * Уведомление (notif_broadcast): всплывающее и лента — подписчикам
 * (use-notif-toasts.tsx), счётчики — свой и раздела; звонок — ещё и окно
 * входящего (второй путь к нему, кроме события «call»).
 */
function handleNotifEvent(qc: QueryClient, e: NotifLiveEvent) {
  if (!e || typeof e.kind !== "string") return;
  refreshShellSoon(qc, partsForNotif(e.kind, !!e.feed));
  if (e.kind === "chat.call") invalidateCalls(qc);
  emitNotifEvent(e);
}

/**
 * «Пересчитай счётчики» (portal_shell_broadcast в базе): уведомления
 * прочитаны или задача открыта на другом устройстве, сообщение об ошибке.
 */
function handleShellEvent(qc: QueryClient, payload: unknown) {
  const parts = (payload as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(parts)) return;
  refreshShellSoon(qc, parts.filter(isShellPart));
  // Комментарии «Что тестировать» (dev_tests_broadcast): перечитает только открытая страница.
  if (parts.includes("dev_tests")) void qc.invalidateQueries({ queryKey: DEV_TESTS_KEY });
}

/** Есть ли в открытом окне чата сообщение с этим номером (не «отправляется»). */
function hasMessage(qc: QueryClient, chatId: string, seq: unknown): boolean {
  if (seq == null) return false;
  const win = qc.getQueryData<ChatWindow>(messagesKey(chatId));
  return !!win?.messages.some((m) => m.seq === Number(seq) && !isLocal(m));
}

/** Последнее ли это сообщение чата по списку чатов (не знаем — считаем, что да). */
function isLastMessage(qc: QueryClient, e: ChatEvent): boolean {
  const row = qc.getQueryData<ChatRow[]>(["chat_list"])?.find((c) => c.id === e.chat_id);
  return !row || e.seq == null || Number(e.seq) >= Number(row.last_seq);
}

function handleChatEvent(qc: QueryClient, e: ChatEvent, me: string | null = null) {
  if (!e?.chat_id) return;
  const open = !!qc.getQueryData<ChatWindow>(messagesKey(e.chat_id));
  switch (e.type) {
    case "message":
      invalidateList(qc);
      // Своё сообщение уже в окне из ответа отправки — страницу не запрашиваем.
      if (open && !hasMessage(qc, e.chat_id, e.seq)) void loadNewer(qc, e.chat_id);
      break;
    case "edit":
    case "react":
    case "delete":
      if (open && e.seq) void refreshMessage(qc, e.chat_id, Number(e.seq));
      // Последнее сообщение — превью в списке чатов: удалили или исправили.
      if (e.type === "delete" || (e.type === "edit" && isLastMessage(qc, e))) invalidateList(qc);
      break;
    case "pin":
      if (open && e.seq) void refreshMessage(qc, e.chat_id, Number(e.seq));
      void qc.invalidateQueries({ queryKey: ["chat_pinned", e.chat_id] });
      break;
    case "read":
      // В событии есть, кто и до какого сообщения прочитал: кэш участников
      // правим на месте. Список и счётчики перезапрашиваем, только если это
      // моё чтение с другого устройства; своё из этой вкладки уже учтено.
      if (e.user_id && e.seq) {
        if (!applyReadEvent(qc, e.chat_id, e.user_id, Number(e.seq), me)) {
          invalidateList(qc);
          // Дочитанный чат гасит и свои уведомления (chat_mark_read).
          refreshShellSoon(qc, ["notifications"]);
        }
      } else {
        void qc.invalidateQueries({ queryKey: ["chat_members", e.chat_id] });
        invalidateList(qc);
      }
      break;
    case "members":
    case "chat":
    case "removed":
      void qc.invalidateQueries({ queryKey: ["chat_members", e.chat_id] });
      invalidateList(qc);
      if (open && e.type !== "removed") void loadNewer(qc, e.chat_id);
      break;
    case "call":
      invalidateCalls(qc, e.chat_id, e.call_id);
      break;
  }
  emitChatEvent(e);
}

/** Подписка вошедшего (монтирует каркас портала один раз). */
export function useChatRealtime(userId: string | null) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    let channel: RealtimeChannel | null = null;
    let cancelled = false;
    let wasConnected = false;
    void (async () => {
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      if (data.session) await supabase.realtime.setAuth(data.session.access_token);
      channel = supabase
        .channel(`user:${userId}`, { config: { private: true } })
        .on("broadcast", { event: "chat" }, ({ payload }) =>
          handleChatEvent(qc, payload as ChatEvent, userId),
        )
        // Задачи (db/migrations/2026-11-08_zz_tasks.sql, task_broadcast): событие
        // с id и номером задачи — дозапрос списков и счётчиков, а из карточек —
        // только этой задачи и связанных с ней (не чаще раза в 500 мс).
        .on("broadcast", { event: "task" }, ({ payload }) =>
          invalidateTaskEvent(qc, payload as TaskEventPayload, userId),
        )
        // Календарь (db/migrations/2026-11-08_zzzzzzzzzzz_calendar.sql,
        // cal_broadcast): приглашение, перенос, ответ — дозапрос календаря.
        .on("broadcast", { event: "calendar" }, () => invalidateCalendarSoon(qc))
        // Уведомление (notif_broadcast в базе): всплывающее в открытом портале
        // и счётчик «Уведомлений» — components/notifications/use-notif-toasts.tsx.
        .on("broadcast", { event: "notif" }, ({ payload }) =>
          handleNotifEvent(qc, payload as NotifLiveEvent),
        )
        .on("broadcast", { event: "shell" }, ({ payload }) => handleShellEvent(qc, payload))
        .subscribe((status) => {
          const ok = status === "SUBSCRIBED";
          setRealtimeConnected(ok);
          // Переподключились — дозапросить всё, что могли пропустить.
          if (ok && wasConnected) {
            invalidateCalls(qc);
            void qc.invalidateQueries({ queryKey: ["chat_list"] });
            // Счётчики рейки — все и одним запросом (и те, чьи ключи ниже
            // сбрасываются вместе с разделом: запрос всё равно общий).
            refreshShell(qc);
            void qc.invalidateQueries({ queryKey: ["tasks"] });
            void qc.invalidateQueries({ queryKey: ["cal"] });
            void qc.invalidateQueries({ queryKey: ["notif_items"] });
            for (const q of qc.getQueryCache().findAll({ queryKey: ["chat_messages"] })) {
              const chatId = q.queryKey[1];
              if (typeof chatId === "string") void loadNewer(qc, chatId);
            }
          }
          if (ok) wasConnected = true;
        });
    })();
    return () => {
      cancelled = true;
      setRealtimeConnected(false);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId, qc]);
}

/** «Печатает…»: тема `chat:<id>`, только участники (политика базы). */
export function joinTypingChannel(
  chatId: string,
  onTyping: (userId: string) => void,
): { send: (userId: string) => void; leave: () => void } {
  const channel = supabase
    .channel(`chat:${chatId}`, { config: { private: true, broadcast: { self: false } } })
    .on("broadcast", { event: "typing" }, ({ payload }) => {
      const uid = (payload as { user_id?: string })?.user_id;
      if (uid) onTyping(uid);
    })
    .subscribe();
  return {
    send: (userId) =>
      void channel.send({ type: "broadcast", event: "typing", payload: { user_id: userId } }),
    leave: () => void supabase.removeChannel(channel),
  };
}
