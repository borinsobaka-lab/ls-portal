/**
 * Открытый чат: шапка (кто, в сети / участников, поиск в чате, сведения),
 * полоса закреплённых (несколько, по кругу), переписка (дни, серии,
 * «Новые сообщения», подгрузка старых вверх, «к последним»), поле ввода.
 * Прочитанным отмечается то, что долистали до низа при открытой вкладке.
 *
 * Переписка виртуальная (virtua): в DOM — только сообщения у экрана, поэтому
 * длинная история не тормозит. Старые сверху — `shift` (место держит сама
 * библиотека), переходы — по номеру в списке; дата при прокрутке — плашкой
 * сверху (липкие заголовки дней в виртуальном списке не работают).
 */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import {
  ArrowDown,
  ArrowLeft,
  BellOff,
  FolderOpen,
  Info,
  Loader2,
  MoreHorizontal,
  Pin,
  Search,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { BellOffSolid, PinSolid } from "@/components/chats/solid-icons";
import { ChatAvatar } from "@/components/chats/chat-avatar";
import { PollDialog, ScheduledBar } from "@/components/chats/chat-extras";
import { AckDialog } from "@/components/chats/chat-sources";
import { ForwardDialog, ReceiptsDialog } from "@/components/chats/dialogs";
import { MessageItem, type MessageActions } from "@/components/chats/message-item";
import type { ComposerHandle, ComposerSend } from "@/components/chats/composer";
import type { MentionCandidate } from "@/hooks/use-mention-suggest";
import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { callErrorText } from "@/lib/chats/call-logic";
import { activeChatCallQuery, startCall, useActiveCall } from "@/lib/chats/calls";
import { useChatCallsEnabled } from "@/lib/chats/calls-config";
import { chatTitle, dayLabel, sameDay, snippetParts, timeOf } from "@/lib/chats/content";
import {
  ackMessage,
  chatErrorText,
  chatMembersQuery,
  chatPinnedQuery,
  chatRpc,
  chatWindowQuery,
  deleteMessage,
  dropLocal,
  editMessage,
  isLocal,
  loadNewer,
  loadNextPage,
  loadOlder,
  markRead,
  openLatest,
  pinMessage,
  refreshWindowTail,
  retryMessage,
  scheduleMessage,
  searchMessages,
  sendMessage,
  toggleReaction,
  type LocalMessage,
} from "@/lib/chats/data";
import { CHAT_BUCKET } from "@/lib/chats/files";
import { usePeople } from "@/lib/chats/people";
import { joinTypingChannel } from "@/lib/chats/realtime";
import { onChatEvent, useRealtimeConnected } from "@/lib/chats/realtime-state";
import type { ChatDoc, ChatMessage, ChatRow } from "@/lib/chats/types";
import { attachmentsLabel } from "@/lib/chats/voice";
import { personSeenLabel } from "@/lib/company";
import { LIVE_GUARD_MS } from "@/lib/shell/batch";
import { cn } from "@/lib/utils";

const Composer = lazy(() => import("@/components/chats/composer"));
const NewTaskDialog = lazy(() =>
  import("@/components/tasks/task-form").then((m) => ({ default: m.NewTaskDialog })),
);

const GROUP_GAP_MS = 5 * 60_000;

/**
 * Обработчик с постоянной ссылкой, который всегда зовёт свежую версию:
 * memo-компоненты (сообщения, поле ввода) не перерисовываются оттого, что
 * у родителя сменилось состояние, от которого зависит обработчик.
 */
function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Пункт меню «⋯» шапки чата на телефоне — как в меню сообщения. */
const HEADER_MENU_ITEM =
  "flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-muted";

export function ChatView({
  chat,
  me,
  focusSeq,
  onBack,
  onInfo,
  group = null,
}: {
  chat: ChatRow;
  me: string;
  /** Открыть на сообщении (?m= в адресе, поиск, упоминание). */
  focusSeq: number | null;
  onBack: () => void;
  onInfo: () => void;
  /**
   * Группа с темами: тема или «Общая» открыты рядом с колонкой тем. «Назад»
   * (к темам) тогда виден до lg — там колонка тем не помещается.
   */
  group?: ChatRow | null;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const live = useRealtimeConnected();
  const { name, person } = usePeople();
  const { confirm, confirmDialog } = useConfirm();
  const title = chatTitle(chat, name);
  const win = useQuery(chatWindowQuery(chat.id, focusSeq));
  const members = useQuery({
    ...chatMembersQuery(chat.id),
    refetchInterval: live ? false : 15_000,
  });
  const pinned = useQuery(chatPinnedQuery(chat.id));
  // Видеозвонки (components/chats/call-layer.tsx): кнопка в шапке и плашка
  // «Идёт видеозвонок» у тех, кто не в нём.
  // В канале звонка нет: он позвонил бы всем подписчикам сразу.
  const callsEnabled =
    useChatCallsEnabled() &&
    chat.kind !== "self" &&
    chat.kind !== "topic" &&
    !chat.settings?.channel;
  const myCall = useActiveCall();
  const liveCall = useQuery({
    ...activeChatCallQuery(chat.id),
    enabled: callsEnabled,
    // С Realtime звонок приходит событием «call»; опрос — редкая страховка.
    refetchInterval: live ? LIVE_GUARD_MS : 10_000,
  });
  // Собеседник, которому писать нельзя («Кому можно»): ответить можно, если он
  // написал сам и личного запрета нет, — решает база (chat_direct_state).
  const peerClosed = chat.kind === "direct" && person(chat.peer_id)?.can_message === false;
  const [calling, setCalling] = useState(false);
  const inThisCall = !!myCall && myCall.chatId === chat.id;
  const callNow = async () => {
    if (calling) return;
    setCalling(true);
    try {
      await startCall(qc, chat.id);
    } catch (e) {
      // Причина отказа Kinescope бывает длинной — даём её прочитать.
      toast.error(callErrorText(e), { duration: 20_000 });
    } finally {
      setCalling(false);
    }
  };
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<VirtualizerHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [forwarding, setForwarding] = useState<ChatMessage[] | null>(null);
  const [taskFrom, setTaskFrom] = useState<ChatMessage | null>(null);
  const [acksOf, setAcksOf] = useState<ChatMessage | null>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const openScheduled = !!(useSearch({ strict: false }) as { scheduled?: boolean }).scheduled;
  const [scheduledList, setScheduledList] = useState(openScheduled);
  const [receipts, setReceipts] = useState<ChatMessage | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [pinIndex, setPinIndex] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [headerMenu, setHeaderMenu] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Граница «Новые сообщения» — какой была при открытии чата.
  const [readMark] = useState(chat.last_read_seq);
  const typingSend = useRef<((uid: string) => void) | null>(null);
  const loadingOlder = useRef(false);
  const loadingNewer = useRef(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [floatDay, setFloatDay] = useState<string | null>(null);
  const floatTimer = useRef(0);
  const pendingScroll = useRef<"bottom" | number | null>(focusSeq ?? "bottom");

  const loaded = useMemo(() => win.data?.messages ?? [], [win.data]);
  // «Избранное» — чат с самим собой: удалённое исчезает без следа.
  const messages = useMemo(
    () =>
      chat.kind === "self"
        ? // И ответ на удалённое — без цитаты «Сообщение удалено».
          loaded
            .filter((m) => !m.deleted)
            .map((m) => (m.reply?.deleted ? { ...m, reply: null } : m))
        : loaded,
    [loaded, chat.kind],
  );
  const lastSeq = loaded.filter((m) => !isLocal(m)).at(-1)?.seq ?? 0;
  const myRole = chat.my_role;
  const isAdmin = myRole !== "member";
  const canPin = chat.kind !== "group" || isAdmin || chat.settings?.pin === "all";
  // Тема: пишут все, кроме закрытой темы и группы «пишут только админы».
  const topicClosed = chat.kind === "topic" && !!chat.settings?.closed;
  const peerWrote = peerClosed && loaded.some((m) => m.author_id === chat.peer_id);
  const direct = useQuery({
    queryKey: ["chat_direct_state", chat.id, peerWrote],
    queryFn: () => chatRpc<{ post: boolean }>("chat_direct_state", { p_chat: chat.id }),
    enabled: peerClosed,
  });
  const peerBlocked = peerClosed && !direct.data?.post;
  const canPost =
    !peerBlocked &&
    (isAdmin ||
      !(
        (chat.kind === "group" && chat.settings?.post === "admins") ||
        (chat.kind === "topic" && (topicClosed || group?.settings?.post === "admins"))
      ));

  // Сколько прочитали другие: личный — собеседник, группа — кто-нибудь.
  const othersRead = useMemo(
    () =>
      Math.max(
        0,
        ...(members.data ?? []).filter((m) => m.user_id !== me).map((m) => Number(m.last_read_seq)),
      ),
    [members.data, me],
  );

  // Состав строкой: «прочитано» меняет кэш участников, но не тех, кого можно
  // упомянуть, — список для поля ввода при этом остаётся прежним.
  const memberIds = (members.data ?? []).map((m) => m.user_id).join(",");
  const candidates: MentionCandidate[] = useMemo(() => {
    const list = (memberIds ? memberIds.split(",") : [])
      .filter((id) => id !== me)
      .map((id) => ({
        id,
        name: name(id),
        avatar: person(id)?.avatar_url ?? null,
        hint: person(id)?.position_name ?? undefined,
      }));
    if (chat.kind === "group" && isAdmin)
      list.unshift({ id: "all", name: "все", avatar: null, hint: "Все участники группы" });
    return list;
  }, [memberIds, me, name, person, chat.kind, isAdmin]);
  const avatar = useCallback((id: string | null) => person(id)?.avatar_url ?? null, [person]);

  // ---- Прокрутка ------------------------------------------------------------

  // Старые сообщения добавились сверху — virtua держит место от конца списка.
  // Только в тот рендер, где прежнее первое сообщение уехало вниз.
  const prevFirstId = useRef<string | undefined>(undefined);
  const prevFirstAt = prevFirstId.current
    ? messages.findIndex((m) => m.id === prevFirstId.current)
    : -1;
  const shift = prevFirstAt > 0;
  useLayoutEffect(() => {
    prevFirstId.current = messages[0]?.id;
  }, [messages]);

  const lastIndex = useRef(messages.length - 1);
  lastIndex.current = messages.length - 1;
  // Свежие сообщения для обработчиков с постоянной ссылкой (переход к
  // сообщению — в меню каждого сообщения: менялся бы с каждым новым
  // сообщением — перерисовывалась бы вся лента).
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const scrollToSeq = useCallback((seq: number) => {
    const i = messagesRef.current.findIndex((m) => m.seq === seq && !isLocal(m));
    if (i < 0 || !list.current) return false;
    list.current.scrollToIndex(i, { align: "center" });
    setHighlight(seq);
    // Подсветка держится 4 с: за 2 с её не успевали заметить после перехода.
    window.setTimeout(() => setHighlight((h) => (h === seq ? null : h)), 4000);
    return true;
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    if (lastIndex.current < 0) return;
    // offset — отступ под последним сообщением (pb у прокрутки).
    list.current?.scrollToIndex(lastIndex.current, { align: "end", smooth, offset: 12 });
  }, []);

  // После загрузки окна — к нужному сообщению, к первому непрочитанному или вниз.
  useLayoutEffect(() => {
    if (!win.data || pendingScroll.current === null) return;
    const target = pendingScroll.current;
    if (target === "bottom") {
      const firstUnread = messages.findIndex(
        (m) => m.seq > readMark && m.author_id !== me && m.kind === "text",
      );
      if (firstUnread >= 0 && lastSeq - readMark > 3)
        list.current?.scrollToIndex(firstUnread, { align: "start", offset: -48 });
      else scrollToBottom();
    } else scrollToSeq(target);
    pendingScroll.current = null;
  }, [win.data, messages, readMark, me, lastSeq, scrollToBottom, scrollToSeq]);

  // Новое сообщение внизу — прокручиваем, если были внизу.
  const prevLen = useRef(messages.length);
  const prevFirst = useRef(messages[0]?.seq);
  const hasNewer = !!win.data?.hasNewer;
  const prevHasNewer = useRef(hasNewer);
  useLayoutEffect(() => {
    const wasOldPlace = prevHasNewer.current;
    prevHasNewer.current = hasNewer;
    const grew = messages.length > prevLen.current;
    const prepended = messages[0]?.seq !== prevFirst.current;
    prevLen.current = messages.length;
    prevFirst.current = messages[0]?.seq;
    if (!grew || prepended) return;
    // Долистали старое место до низа — добавилась следующая страница: читаем
    // её с того же места, а не прыгаем в конец.
    if (wasOldPlace) {
      setAtBottom(false);
      return;
    }
    const lastMine = messages.at(-1)?.author_id === me;
    if (atBottom || lastMine) scrollToBottom(true);
  }, [messages, hasNewer, atBottom, me, scrollToBottom]);

  // Открылась клавиатура, выросло поле ввода (ответ, файлы, панель) — лента
  // стала ниже: кто был внизу, остаётся внизу, последнее сообщение не уходит
  // под поле.
  const atBottomRef = useRef(true);
  atBottomRef.current = atBottom;
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const next = el.clientHeight;
      if (next < height && atBottomRef.current) el.scrollTop = el.scrollHeight;
      height = next;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(async () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAtBottom(bottom);
    // Дата сообщения у верхнего края — плашкой, пока листают.
    const top = list.current && messages.length ? list.current.findItemIndex(el.scrollTop) : -1;
    const at = top >= 0 ? messages[top] : undefined;
    if (at && el.scrollTop > 0) {
      setFloatDay(dayLabel(at.created_at));
      window.clearTimeout(floatTimer.current);
      floatTimer.current = window.setTimeout(() => setFloatDay(null), 1200);
    }
    if (bottom && win.data?.hasNewer && !loadingNewer.current) {
      loadingNewer.current = true;
      void loadNextPage(qc, chat.id)
        .catch(() => {})
        .finally(() => {
          loadingNewer.current = false;
        });
    }
    if (el.scrollTop < 400 && win.data?.hasOlder && !loadingOlder.current) {
      loadingOlder.current = true;
      setOlderBusy(true);
      try {
        await loadOlder(qc, chat.id);
      } finally {
        loadingOlder.current = false;
        setOlderBusy(false);
      }
    }
  }, [qc, chat.id, messages, win.data?.hasOlder, win.data?.hasNewer]);
  useEffect(() => () => window.clearTimeout(floatTimer.current), []);

  // ---- Прочтение ------------------------------------------------------------

  useEffect(() => {
    if (!atBottom || win.data?.hasNewer || lastSeq === 0) return;
    const mark = () => {
      if (document.visibilityState === "visible" && document.hasFocus())
        void markRead(qc, chat.id, lastSeq).catch(() => {});
    };
    mark();
    window.addEventListener("focus", mark);
    return () => window.removeEventListener("focus", mark);
  }, [atBottom, lastSeq, chat.id, qc, win.data?.hasNewer]);

  // ---- Без Realtime — опрос ------------------------------------------------------

  useEffect(() => {
    if (live) return;
    // Скрытая вкладка базу не опрашивает; вернулись — сразу догоняем.
    const newer = () => void loadNewer(qc, chat.id).catch(() => {});
    const tail = () => void refreshWindowTail(qc, chat.id).catch(() => {});
    const fast = window.setInterval(() => {
      if (!document.hidden) newer();
    }, 4000);
    const slow = window.setInterval(() => {
      if (!document.hidden) tail();
    }, 20_000);
    const onVisible = () => {
      if (document.hidden) return;
      newer();
      tail();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(fast);
      window.clearInterval(slow);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [live, qc, chat.id]);

  // ---- «Печатает…» --------------------------------------------------------------

  // Кто печатает — в ChatSubtitle (ниже): его состояние не перерисовывает ленту.
  // Меня убрали из группы (или её удалили) — к списку чатов.
  useEffect(
    () =>
      onChatEvent((e) => {
        if (e.chat_id === chat.id && e.type === "removed") navigate({ to: "/chats" });
      }),
    [chat.id, navigate],
  );

  // ---- Действия -----------------------------------------------------------------

  const jump = useCallback(
    async (seq: number) => {
      if (scrollToSeq(seq)) return;
      pendingScroll.current = seq;
      try {
        await qc.fetchQuery({ ...chatWindowQuery(chat.id, seq), staleTime: 0 });
      } catch (e) {
        toast.error(chatErrorText(e));
      }
    },
    [qc, chat.id, scrollToSeq],
  );

  // Переход по ?m= уже открытого чата (упоминание, поиск): только новый seq.
  const lastFocus = useRef(focusSeq);
  useEffect(() => {
    if (!focusSeq || !win.data || lastFocus.current === focusSeq) return;
    lastFocus.current = focusSeq;
    void jump(focusSeq);
  }, [focusSeq, win.data, jump]);

  const toLatest = async () => {
    if (win.data?.hasNewer) {
      pendingScroll.current = "bottom";
      await openLatest(qc, chat.id);
    } else scrollToBottom(true);
  };

  const actions: MessageActions = useMemo(
    () => ({
      // Курсор в поле — сразу в касании пункта меню: iPhone показывает
      // клавиатуру только на фокус из действия человека, не из эффекта.
      reply: (m) => {
        setEditing(null);
        setReplyTo(m);
        composer.current?.focus();
      },
      react: (m, emoji) =>
        void toggleReaction(qc, m, emoji, me).catch((e) => toast.error(chatErrorText(e))),
      copyText: (m) =>
        void navigator.clipboard.writeText(m.text).then(() => toast.success("Текст скопирован")),
      copyLink: (m) =>
        void navigator.clipboard
          .writeText(`${window.location.origin}/chats/${m.chat_id}?m=${m.seq}`)
          .then(() => toast.success("Ссылка скопирована")),
      forward: (m) => setForwarding([m]),
      task: (m) => setTaskFrom(m),
      ack: (m) => void ackMessage(qc, m).catch((e) => toast.error(chatErrorText(e))),
      acks: (m) => setAcksOf(m),
      pin: (m, on) => void pinMessage(qc, m, on).catch((e) => toast.error(chatErrorText(e))),
      receipts: (m) => setReceipts(m),
      edit: (m) => {
        setReplyTo(null);
        setEditing(m);
        composer.current?.focus();
      },
      remove: async (m) => {
        const ok = await confirm({
          title: "Удалить сообщение?",
          description: "Его не увидит никто в чате. Вернуть нельзя.",
          confirmLabel: "Удалить",
        });
        if (ok) void deleteMessage(qc, m).catch((e) => toast.error(chatErrorText(e)));
      },
      jump: (seq) => void jump(seq),
      retry: (m) =>
        void retryMessage(qc, m as LocalMessage, me).catch((e) => toast.error(chatErrorText(e))),
      discard: (m) => dropLocal(qc, m as LocalMessage),
    }),
    [qc, me, confirm, jump],
  );

  const onSend = useStableCallback(async (msg: ComposerSend) => {
    const reply = replyTo;
    setReplyTo(null);
    // Открыто старое место — отправка сначала вернёт к последним сообщениям.
    if (win.data?.hasNewer) pendingScroll.current = "bottom";
    try {
      await sendMessage(qc, {
        chatId: chat.id,
        content: msg.content,
        text: msg.text,
        replyTo: reply,
        attachments: msg.attachments,
        authorId: me,
      });
    } catch (e) {
      toast.error(`Не отправлено: ${chatErrorText(e)}`);
    }
  });

  const onSchedule = useStableCallback(async (msg: ComposerSend, at: Date) => {
    try {
      await scheduleMessage(qc, chat.id, { ...msg, replyTo: replyTo?.seq ?? null }, at);
      setReplyTo(null);
    } catch (e) {
      toast.error(chatErrorText(e));
      throw e;
    }
  });

  const onEdit = useStableCallback(async (msg: ComposerSend) => {
    if (!editing) return;
    try {
      await editMessage(
        qc,
        editing.id,
        msg.content ?? ({ type: "doc", content: [] } as ChatDoc),
        msg.text,
      );
      setEditing(null);
    } catch (e) {
      toast.error(chatErrorText(e));
      throw e;
    }
  });

  const editLast = useStableCallback(() => {
    const last = [...messages]
      .reverse()
      .find(
        (m) => m.author_id === me && m.kind === "text" && !m.event && !m.deleted && !isLocal(m),
      );
    if (last) actions.edit(last);
  });
  const cancelReply = useCallback(() => setReplyTo(null), []);
  const cancelEdit = useCallback(() => setEditing(null), []);
  const sendTyping = useCallback(() => typingSend.current?.(me), [me]);
  const openPoll = useCallback(() => setPollOpen(true), []);

  // ---- Шапка ---------------------------------------------------------------------

  const peer = chat.kind === "direct" ? person(chat.peer_id) : undefined;
  const subtitle =
    chat.kind === "self"
      ? "Заметки и пересланное для себя"
      : chat.kind === "direct"
        ? peer
          ? [personSeenLabel(peer), peer.position_name].filter(Boolean).join(" · ")
          : ""
        : chat.kind === "topic"
          ? `Тема в «${group?.title ?? "группе"}»${topicClosed ? " · закрыта" : ""}`
          : `${group ? "Общая тема · " : ""}${chat.member_count} ${plural(chat.member_count, "участник", "участника", "участников")}`;
  const muted =
    chat.notify !== "all" || (chat.muted_until && new Date(chat.muted_until) > new Date());
  const pins = pinned.data ?? [];
  const pin = pins[pinIndex % Math.max(pins.length, 1)];

  return (
    <div
      className="relative flex h-full min-h-0 flex-col bg-chat-bg"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files") && canPost) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canPost) return;
        e.preventDefault();
        setDragging(false);
        composer.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {/*
        На телефоне (до md) справа — только звонок и «⋯»: поиск, сведения и
        переход к задаче / проекту — в меню «⋯», чтобы имени собеседника
        оставалось больше места (решение владельца 2026-11-08). С md — как
        было, отдельными кнопками.
      */}
      <header className="flex shrink-0 items-center gap-1 border-b bg-background px-2 py-2 sm:px-3 md:h-16 md:gap-2 md:py-0">
        <Button
          variant="ghost"
          size="icon"
          className={group ? "lg:hidden" : "md:hidden"}
          aria-label={group ? "К темам группы" : "К списку чатов"}
          onClick={onBack}
        >
          <ArrowLeft className="size-5" />
        </Button>
        <button
          type="button"
          onClick={onInfo}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left"
        >
          <ChatAvatar chat={chat} title={title} size="sm" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-semibold" title={title}>
                {title}
              </span>
              {muted && (
                <BellOffSolid
                  className="size-4.5 shrink-0 text-foreground/60"
                  aria-label="Без звука"
                />
              )}
            </span>
            <ChatSubtitle
              chatId={chat.id}
              me={me}
              live={live}
              name={name}
              idle={subtitle}
              sendRef={typingSend}
            />
          </span>
        </button>
        {chat.kind === "project" && chat.settings?.project_id && (
          <Button variant="ghost" size="sm" asChild className="text-chat-accent max-md:hidden">
            <Link to="/tasks/projects/$projectId" params={{ projectId: chat.settings.project_id }}>
              <FolderOpen className="size-4" />
              Задачи проекта
            </Link>
          </Button>
        )}
        {callsEnabled && !peerClosed && (
          // С md — зелёная кнопка с подписью, на телефоне — круглая зелёная
          // с иконкой: подпись занимала шапку (решения владельца 2026-11-08).
          <Button
            size="sm"
            variant="success"
            className="shrink-0 bg-emerald-600 text-white hover:bg-emerald-700 max-md:size-9 max-md:px-0"
            aria-label={inThisCall ? "Вы в звонке" : "Видеозвонок"}
            title={inThisCall ? "Вы уже в этом звонке" : "Начать видеозвонок"}
            disabled={calling || inThisCall}
            onClick={() => void callNow()}
          >
            {calling ? <Loader2 className="animate-spin" /> : <Video />}
            <span className="max-md:hidden">{inThisCall ? "Вы в звонке" : "Видеозвонок"}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="max-md:hidden"
          aria-label="Поиск в чате"
          title="Поиск в чате"
          aria-pressed={searchOpen}
          onClick={() => setSearchOpen((v) => !v)}
        >
          <Search className="size-5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="max-md:hidden"
          aria-label="Сведения о чате"
          title="Сведения о чате"
          onClick={onInfo}
        >
          <Info className="size-5" />
        </Button>
        <Popover open={headerMenu} onOpenChange={setHeaderMenu}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 md:hidden"
              aria-label="Ещё"
              title="Ещё"
            >
              <MoreHorizontal className="size-5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent mobileSheet align="end" className="w-56 p-1">
            <button
              type="button"
              className={HEADER_MENU_ITEM}
              onClick={() => {
                setHeaderMenu(false);
                setSearchOpen((v) => !v);
              }}
            >
              <Search className="size-4" />
              {searchOpen ? "Закрыть поиск" : "Поиск в чате"}
            </button>
            <button
              type="button"
              className={HEADER_MENU_ITEM}
              onClick={() => {
                setHeaderMenu(false);
                onInfo();
              }}
            >
              <Info className="size-4" />
              Сведения о чате
            </button>
            {chat.kind === "project" && chat.settings?.project_id && (
              <Link
                to="/tasks/projects/$projectId"
                params={{ projectId: chat.settings.project_id }}
                className={HEADER_MENU_ITEM}
                onClick={() => setHeaderMenu(false)}
              >
                <FolderOpen className="size-4" />
                Задачи проекта
              </Link>
            )}
          </PopoverContent>
        </Popover>
      </header>

      {callsEnabled && liveCall.data && !inThisCall && (
        <div className="flex shrink-0 items-center gap-3 border-b bg-emerald-50 px-4 py-2 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
          <Video className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            Идёт видеозвонок
            {(() => {
              const n = liveCall.data.members.filter((m) => m.state === "joined").length;
              return n ? ` · в звонке ${n}` : "";
            })()}
          </span>
          <Button
            size="sm"
            variant="success"
            className="bg-emerald-600 text-white hover:bg-emerald-700"
            disabled={calling || !liveCall.data.ready}
            onClick={() => void callNow()}
          >
            {calling && <Loader2 className="animate-spin" />}
            Присоединиться
          </Button>
        </div>
      )}

      {searchOpen && (
        <InChatSearch
          chatId={chat.id}
          name={name}
          onJump={(seq) => void jump(seq)}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {pin && (
        <button
          type="button"
          onClick={() => {
            void jump(pin.seq);
            setPinIndex((i) => i + 1);
          }}
          className="flex shrink-0 items-center gap-3 border-b bg-background px-4 py-2 text-left hover:bg-muted/50"
        >
          <PinSolid className="size-5 shrink-0 text-chat-accent" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium text-chat-accent">
              Закреплённое
              {pins.length > 1 ? ` ${(pinIndex % pins.length) + 1} из ${pins.length}` : ""}
            </span>
            <span className="block truncate text-sm">
              {pin.text || attachmentsLabel(pin.attachments)}
            </span>
          </span>
        </button>
      )}

      {/* Фон ленты ровный: градиент мешал читать (решение владельца 2026-12-24).
          Контейнер — по нему считает свой размер играющий кружочек. */}
      <div className="relative flex min-h-0 flex-1 flex-col [container-type:size]">
        <div
          ref={scroller}
          onScroll={() => void onScroll()}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {win.isPending ? (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            </div>
          ) : messages.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
              {chat.kind === "self"
                ? "Пишите сюда заметки и пересылайте важное — видите только вы."
                : "Сообщений пока нет. Напишите первым!"}
            </div>
          ) : (
            <>
              {/* Короткая переписка прижата к низу, как в мессенджерах. */}
              <div className="flex-1" />
              <Virtualizer
                ref={list}
                scrollRef={scroller}
                data={messages}
                shift={shift}
                bufferSize={600}
              >
                {(m, i) => {
                  const prev = messages[i - 1];
                  const newDay = !prev || !sameDay(prev.created_at, m.created_at);
                  const first =
                    newDay ||
                    !prev ||
                    prev.author_id !== m.author_id ||
                    prev.kind === "system" ||
                    new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() >
                      GROUP_GAP_MS;
                  const unreadStart =
                    m.seq > readMark &&
                    (!prev || prev.seq <= readMark) &&
                    m.author_id !== me &&
                    readMark > 0;
                  return (
                    <div key={m.id}>
                      {newDay && (
                        <div className="my-2 flex justify-center">
                          <span className="rounded-full bg-background/90 px-3 py-0.5 text-xs font-medium text-muted-foreground shadow-xs ring-1 ring-border">
                            {dayLabel(m.created_at)}
                          </span>
                        </div>
                      )}
                      {unreadStart && (
                        <div className="my-2 flex items-center gap-3 px-4 text-xs font-medium text-chat-accent">
                          <span className="h-px flex-1 bg-chat-accent/40" /> Новые сообщения{" "}
                          <span className="h-px flex-1 bg-chat-accent/40" />
                        </div>
                      )}
                      <MessageItem
                        m={m}
                        me={me}
                        first={first}
                        showAuthor={chat.kind !== "direct" && chat.kind !== "self"}
                        readByOthers={othersRead >= m.seq}
                        highlighted={highlight === m.seq}
                        canPin={canPin}
                        canDelete={m.author_id === me || (chat.kind === "group" && isAdmin)}
                        canManage={m.author_id === me || isAdmin}
                        name={name}
                        avatar={avatar}
                        actions={actions}
                      />
                    </div>
                  );
                }}
              </Virtualizer>
              {/* Без привязки прокрутки: иначе браузер держит на месте этот
                  отступ, а не сообщения, — и подгрузка снизу уносит в конец. */}
              <div className="h-3 shrink-0 [overflow-anchor:none]" />
            </>
          )}
        </div>
        {(floatDay || olderBusy) && messages.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
            {/* Непрозрачная и с тенью: сквозь полупрозрачную читался текст
                сообщений под ней. */}
            <span className="flex items-center gap-1.5 rounded-full bg-background px-3 py-1 text-xs font-medium text-muted-foreground shadow-md ring-1 ring-border">
              {olderBusy && <Loader2 className="size-3 animate-spin" />}
              {floatDay ?? "Загружаем…"}
            </span>
          </div>
        )}
      </div>

      {(!atBottom || win.data?.hasNewer) && messages.length > 0 && (
        <Button
          variant="outline"
          size="icon"
          className="absolute right-4 bottom-24 z-20 size-10 rounded-full bg-background shadow-md"
          aria-label="К последним сообщениям"
          onClick={() => void toLatest()}
        >
          <ArrowDown className="size-5" />
          {chat.unread > 0 && (
            <span className="absolute -top-1.5 -right-1.5 rounded-full bg-chat-accent px-1.5 text-xs font-semibold leading-4 text-chat-accent-foreground">
              {chat.unread > 99 ? "99+" : chat.unread}
            </span>
          )}
        </Button>
      )}

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-30 m-2 flex items-center justify-center rounded-xl border-2 border-dashed border-chat-accent bg-background/80 text-sm font-medium">
          Отпустите, чтобы прикрепить файлы
        </div>
      )}

      {canPost && (
        <ScheduledBar chatId={chat.id} openList={scheduledList} onOpenList={setScheduledList} />
      )}
      <Suspense fallback={<div className="h-14 border-t bg-background" />}>
        <Composer
          key={chat.id}
          ref={composer}
          chatId={chat.id}
          candidates={candidates}
          replyTo={replyTo}
          editing={editing}
          authorName={name}
          disabledReason={
            canPost
              ? null
              : peerBlocked
                ? "Этому человеку вам нельзя писать — попросите администратора портала"
                : chat.settings?.channel
                  ? "Это канал: пишут администраторы, вы отмечаете «Прочитал»"
                  : topicClosed
                    ? "Тема закрыта: пишут только администраторы"
                    : "В этой группе пишут только администраторы"
          }
          onCancelReply={cancelReply}
          onCancelEdit={cancelEdit}
          onSend={onSend}
          onEdit={onEdit}
          onTyping={sendTyping}
          onEditLast={editLast}
          onSchedule={onSchedule}
          onPoll={chat.kind === "self" ? undefined : openPoll}
        />
      </Suspense>

      <ForwardDialog messages={forwarding} onClose={() => setForwarding(null)} />
      {taskFrom && (
        <Suspense fallback={null}>
          <NewTaskDialog
            open
            onClose={() => setTaskFrom(null)}
            fromMessage={{
              chatId: taskFrom.chat_id,
              seq: taskFrom.seq,
              text: taskFrom.text,
              authorName: name(taskFrom.author_id),
              attachments: taskFrom.attachments,
              bucket: CHAT_BUCKET,
            }}
            onCreated={() => void loadNewer(qc, chat.id)}
          />
        </Suspense>
      )}
      <ReceiptsDialog message={receipts} onClose={() => setReceipts(null)} />
      <AckDialog message={acksOf} onClose={() => setAcksOf(null)} />
      <PollDialog chatId={chat.id} open={pollOpen} onClose={() => setPollOpen(false)} />
      {confirmDialog}
    </div>
  );
}

/**
 * Вторая строка шапки: «печатает…» или обычная подпись. Канал «печатает» и
 * его состояние живут здесь — событие от собеседника перерисовывает одну
 * строку, а не всю переписку.
 */
function ChatSubtitle({
  chatId,
  me,
  live,
  name,
  idle,
  sendRef,
}: {
  chatId: string;
  me: string;
  live: boolean;
  name: (id: string | null) => string;
  /** Подпись, когда никто не печатает. */
  idle: string;
  /** Сюда кладётся отправка своего «печатаю» (её зовёт поле ввода). */
  sendRef: { current: ((uid: string) => void) | null };
}) {
  const [typing, setTyping] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!live) return;
    const ch = joinTypingChannel(chatId, (uid) => setTyping((t) => ({ ...t, [uid]: Date.now() })));
    sendRef.current = ch.send;
    return () => {
      sendRef.current = null;
      ch.leave();
    };
  }, [live, chatId, sendRef]);
  // Таймер нужен, только пока кто-то печатает.
  const anyone = Object.keys(typing).length > 0;
  useEffect(() => {
    if (!anyone) return;
    const t = window.setInterval(() => {
      setTyping((cur) => {
        const now = Date.now();
        const next = Object.fromEntries(Object.entries(cur).filter(([, at]) => now - at < 5000));
        return Object.keys(next).length === Object.keys(cur).length ? cur : next;
      });
    }, 1500);
    return () => window.clearInterval(t);
  }, [anyone]);
  const names = Object.keys(typing)
    .filter((uid) => uid !== me)
    .map((uid) => name(uid).split(/\s+/)[1] ?? name(uid));
  return (
    <span
      className={cn(
        "block truncate text-xs",
        names.length ? "text-chat-accent" : "text-muted-foreground",
      )}
    >
      {names.length > 0
        ? `${names.join(", ")} ${names.length > 1 ? "печатают" : "печатает"}…`
        : idle}
    </span>
  );
}

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function InChatSearch({
  chatId,
  name,
  onJump,
  onClose,
}: {
  chatId: string;
  name: (id: string | null) => string;
  onJump: (seq: number) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q.trim(), 300);
  const { data = [], isFetching } = useQuery({
    queryKey: ["chat_search", chatId, query],
    queryFn: () => searchMessages(query, chatId),
    enabled: query.length >= 2,
  });
  return (
    <div className="shrink-0 border-b bg-background px-3 py-2">
      <div className="flex items-center gap-2">
        <SearchInput
          value={q}
          onChange={setQ}
          placeholder="Поиск по словам в этом чате"
          autoFocus
          wrapperClassName="flex-1"
        />
        <Button variant="ghost" size="icon" aria-label="Закрыть поиск" onClick={onClose}>
          <X className="size-5" />
        </Button>
      </div>
      {query.length >= 2 && (
        <div className="mt-2 max-h-64 overflow-y-auto">
          {isFetching && data.length === 0 ? (
            <Loader2 className="mx-auto my-3 size-4 animate-spin text-muted-foreground" />
          ) : data.length === 0 ? (
            <p className="py-3 text-center text-sm text-muted-foreground">Ничего не нашли</p>
          ) : (
            data.map((h) => (
              <button
                key={h.message_id}
                type="button"
                onClick={() => onJump(h.seq)}
                className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-muted"
              >
                <span className="flex justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-medium">{name(h.author_id)}</span>
                  <span className="shrink-0">
                    {dayLabel(h.created_at)}, {timeOf(h.created_at)}
                  </span>
                </span>
                <span className="line-clamp-2 text-sm">
                  {snippetParts(h.snippet).map((p, i) =>
                    p.hit ? (
                      <mark key={i} className="rounded bg-amber-200/70 px-0.5 text-inherit">
                        {p.text}
                      </mark>
                    ) : (
                      <span key={i}>{p.text}</span>
                    ),
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
