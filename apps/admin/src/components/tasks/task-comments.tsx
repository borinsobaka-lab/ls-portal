/**
 * Комментарии и события задачи (решения владельца 2026-12-17, 2026-12-18 —
 * как в его таск-трекере): справа в карточке, всегда на экране. Сверху —
 * поле «Напишите комментарий…»: нажатие открывает редактор с
 * форматированием (тот же TipTap, что у описания; хранится Markdown, «@» —
 * упомянуть коллегу, ему придёт уведомление), Ctrl/Cmd+Enter — отправить. Ниже — одна лента,
 * новые сверху: комментарии на белых плашках (аватарка, автор, «5 минут
 * назад») и события задачи — кто поставил, сменил статус, срок, исполнителя
 * (`task_history`); «Скрыть события» — только комментарии (помнится на
 * устройстве). Пишет любой, кто видит задачу; уведомление о новом —
 * участникам задачи (`task.comment`), ответ — и автору комментария.
 * Изменить — автор, удалить — автор, постановщик, руководитель. Файлы — с
 * докачкой (lib/resumable-upload.ts) в папку `<задача>/comments/<я>/`,
 * кнопкой, вставкой и перетаскиванием. Данные — lib/tasks/comments.ts;
 * `?comment=<id>` (ссылка из уведомления) — прокрутка и подсветка.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Reply,
  RotateCw,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { DescriptionField } from "@/components/description-field";
import { StaffAvatar } from "@/components/employee-photo";
import { KbImageLightbox, type LightboxImage } from "@/components/kb/image-lightbox";
import { MarkdownDescription } from "@/components/markdown-description";
import type { MentionCandidate } from "@/hooks/use-mention-suggest";
import { Button } from "@/components/ui/button";
import { usePeople } from "@/lib/chats/people";
import { formatDateTime } from "@/lib/format";
import {
  downloadStorageFile,
  formatFileSize,
  signedFileUrl,
  startResumableUpload,
  useTileUrl,
  type ResumableUpload,
} from "@/lib/resumable-upload";
import { preloadDescriptionEditor } from "@/lib/rich-text/editor-chunk";
import {
  addComment,
  commentFolder,
  deleteComment,
  editComment,
  replyPreview,
  useTaskComments,
  type CommentFile,
  type TaskComment,
} from "@/lib/tasks/comments";
import { TASK_BUCKET, taskErrorText, useTaskHistory } from "@/lib/tasks/data";
import { eventText, relTime } from "@/lib/tasks/logic";
import type { TaskEvent, TaskFull } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const MAX_FILES = 10;
/** Показывать ли события задачи в ленте — на устройстве, по умолчанию да. */
const EVENTS_KEY = "portal.taskEvents";

type Upload = {
  key: string;
  name: string;
  progress: number;
  waiting?: boolean;
  error?: string;
  file?: CommentFile;
};

type FeedItem =
  | { type: "comment"; at: string; comment: TaskComment }
  | { type: "event"; at: string; event: TaskEvent };

const commentAnchor = (id: string) => `task-comment-${id}`;

function scrollToComment(id: string) {
  document
    .getElementById(commentAnchor(id))
    ?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/** «Сейчас» для подписей «5 минут назад» — раз в минуту. */
function useMinuteNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function TaskComments({
  task,
  me,
  tz,
  focusId,
}: {
  task: TaskFull;
  me: string;
  tz: string;
  focusId?: string | null;
}) {
  const { items, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } = useTaskComments(
    task.id,
  );
  const [events, setEvents] = useState(() => {
    try {
      return localStorage.getItem(EVENTS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const history = useTaskHistory(events ? task.id : null);
  const [replyTo, setReplyTo] = useState<TaskComment | null>(null);
  const [viewer, setViewer] = useState<LightboxImage[] | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const now = useMinuteNow();

  const toggleEvents = () => {
    try {
      localStorage.setItem(EVENTS_KEY, events ? "0" : "1");
    } catch {
      /* без хранилища — только до закрытия */
    }
    setEvents(!events);
  };

  // Комментарии и события — одной лентой, новые сверху. Пока загружены не
  // все комментарии, события старше самого раннего из них не показываем:
  // иначе они встали бы между ещё не загруженными комментариями.
  const feed = useMemo(() => {
    const list: FeedItem[] = items.map((c) => ({ type: "comment", at: c.created_at, comment: c }));
    if (events) {
      const from = hasNextPage ? items[0]?.created_at : undefined;
      for (const e of history.data ?? [])
        if (!from || e.created_at >= from) list.push({ type: "event", at: e.created_at, event: e });
    }
    return list.sort((a, b) => b.at.localeCompare(a.at));
  }, [items, events, history.data, hasNextPage]);

  // Переход по ссылке из уведомления — к комментарию, с подсветкой на 4 с.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || focused.current === focusId || !items.some((c) => c.id === focusId)) return;
    focused.current = focusId;
    setLit(focusId);
    requestAnimationFrame(() => scrollToComment(focusId));
    const t = setTimeout(() => setLit(null), 4000);
    return () => clearTimeout(t);
  }, [focusId, items]);

  const openImage = (f: CommentFile) =>
    void signedFileUrl(TASK_BUCKET, f.path)
      .then((src) => setViewer([{ src, name: f.name }]))
      .catch((e) => toast.error(String(e)));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-2 sm:px-5">
        <h3 className="flex min-w-0 items-center gap-2 font-semibold">
          <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">
            Комментарии<span className="max-md:hidden"> и события</span>
          </span>
        </h3>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto shrink-0"
          title={events ? "Скрыть события задачи" : "Показать события задачи"}
          onClick={toggleEvents}
        >
          {events ? "Скрыть события" : "Показать события"}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4 sm:px-5">
        <div ref={top} className="scroll-mt-4">
          <Composer
            task={task}
            me={me}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            onSent={() => setReplyTo(null)}
          />
        </div>
        {isPending ? (
          <div className="flex h-16 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : feed.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            Пока нет комментариев. Напишите первый — участники задачи получат уведомление.
          </p>
        ) : (
          <ol className="mt-4 space-y-4">
            {feed.map((it) =>
              it.type === "comment" ? (
                <CommentItem
                  key={it.comment.id}
                  task={task}
                  comment={it.comment}
                  me={me}
                  tz={tz}
                  now={now}
                  lit={lit === it.comment.id}
                  onReply={() => {
                    setReplyTo(it.comment);
                    top.current?.scrollIntoView({ block: "nearest" });
                  }}
                  onOpenImage={openImage}
                />
              ) : (
                <EventItem key={`e${it.event.id}`} event={it.event} tz={tz} now={now} />
              ),
            )}
          </ol>
        )}
        {hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-3"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage && <Loader2 className="size-4 animate-spin" />}
            Показать более ранние
          </Button>
        )}
      </div>
      <KbImageLightbox
        images={viewer ?? []}
        index={viewer ? 0 : null}
        protect={false}
        onIndex={() => {}}
        onClose={() => setViewer(null)}
      />
    </div>
  );
}

function Avatar({ id, small }: { id: string | null; small?: boolean }) {
  const { name, person } = usePeople();
  return (
    <StaffAvatar
      value={id ? (person(id)?.avatar_url ?? null) : null}
      name={id ? name(id) : "?"}
      className={cn("shrink-0 text-xs", small ? "size-6" : "size-8")}
    />
  );
}

/** Событие задачи в ленте: маленькая аватарка, «Имя что сделал(а)», когда. */
function EventItem({ event: e, tz, now }: { event: TaskEvent; tz: string; now: number }) {
  const { name } = usePeople();
  return (
    <li className="flex gap-3 text-sm">
      <span className="flex w-8 shrink-0 justify-center">
        <Avatar id={e.actor_id} small />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="break-words text-muted-foreground">
          <span className="font-medium text-foreground">
            {e.actor_id ? name(e.actor_id) : "Портал"}
          </span>{" "}
          {eventText(e, name, tz)}
        </p>
        {e.reason && (
          <p className="mt-1 rounded-md bg-background/70 px-2 py-1 text-muted-foreground">
            {e.reason}
          </p>
        )}
        <time
          className="text-xs text-muted-foreground tabular-nums"
          dateTime={e.created_at}
          title={formatDateTime(e.created_at)}
        >
          {relTime(e.created_at, tz, now)}
        </time>
      </div>
    </li>
  );
}

/** Кого упомянуть: сначала участники задачи, дальше — кого можно в неё добавить. */
function useMentionPeople(task: TaskFull, me: string): MentionCandidate[] {
  const { people } = usePeople();
  return useMemo(() => {
    const inTask = new Set(task.members.map((m) => m.user_id));
    const list = people
      .filter((p) => p.user_id !== me && (inTask.has(p.user_id) || p.can_watch))
      .map((p) => ({
        id: p.user_id,
        name: p.full_name,
        avatar: p.avatar_url,
        hint: inTask.has(p.user_id) ? "В этой задаче" : (p.position_name ?? undefined),
      }));
    return [...list.filter((c) => inTask.has(c.id)), ...list.filter((c) => !inTask.has(c.id))];
  }, [people, task.members, me]);
}

function CommentItem({
  task,
  comment: c,
  me,
  tz,
  now,
  lit,
  onReply,
  onOpenImage,
}: {
  task: TaskFull;
  comment: TaskComment;
  me: string;
  tz: string;
  now: number;
  lit: boolean;
  onReply: () => void;
  onOpenImage: (f: CommentFile) => void;
}) {
  const qc = useQueryClient();
  const { name } = usePeople();
  const mentions = useMentionPeople(task, me);
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    if (!draft.trim()) return void toast.info("Напишите комментарий");
    setBusy(true);
    try {
      await editComment(qc, c.id, draft);
      setEditing(false);
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: "Удалить комментарий?", confirmLabel: "Удалить" }))) return;
    try {
      await deleteComment(qc, c.task_id, c.id);
    } catch (e) {
      toast.error(taskErrorText(e));
    }
  };

  const images = c.attachments.filter((f) => /^image\//.test(f.mime));
  const files = c.attachments.filter((f) => !/^image\//.test(f.mime));
  const mine = !!c.author_id && c.author_id === me;

  return (
    <li id={commentAnchor(c.id)} className="flex scroll-mt-24 gap-3">
      <Avatar id={c.author_id} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{c.author_id ? name(c.author_id) : "—"}</span>
          <time
            className="text-xs text-muted-foreground tabular-nums"
            dateTime={c.created_at}
            title={formatDateTime(c.created_at)}
          >
            {relTime(c.created_at, tz, now)}
            {c.edited_at && !c.deleted && " · изменён"}
          </time>
        </div>
        {editing ? (
          <div
            className="mt-1.5 space-y-2"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditing(false);
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void save();
              }
            }}
          >
            <DescriptionField
              value={c.body}
              onChange={setDraft}
              autoFocus
              size="compact"
              label="Комментарий"
              placeholder="Комментарий"
              mentions={mentions}
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Отмена
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void save()}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                Сохранить
              </Button>
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "mt-1.5 space-y-2 rounded-lg border bg-background px-3 py-2 shadow-xs transition-shadow",
              lit && "ring-2 ring-chat-accent ring-offset-2 ring-offset-muted",
            )}
          >
            {c.reply_to && (
              <button
                type="button"
                className="block w-full rounded-md border-l-2 border-chat-accent bg-muted/50 px-2 py-1 text-left text-xs"
                onClick={() => scrollToComment(c.reply_to!.id)}
              >
                <span className="font-medium">{name(c.reply_to.author_id ?? "")}</span>
                <span className="block truncate text-muted-foreground">
                  {replyPreview(c.reply_to)}
                </span>
              </button>
            )}
            {c.deleted ? (
              <p className="text-sm text-muted-foreground italic">Комментарий удалён</p>
            ) : (
              c.body && <MarkdownDescription text={c.body} />
            )}
            {images.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {images.map((f) => (
                  <ImageTile key={f.path} file={f} onOpen={() => onOpenImage(f)} />
                ))}
              </div>
            )}
            {files.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    title={`Скачать «${f.name}»`}
                    className="flex max-w-64 items-center gap-2 rounded-lg border bg-background px-2 py-1.5 text-left text-xs hover:bg-muted/50"
                    onClick={() =>
                      void downloadStorageFile(TASK_BUCKET, f).catch((e) => toast.error(String(e)))
                    }
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">{f.name}</span>
                    <span className="shrink-0 text-muted-foreground">{formatFileSize(f.size)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!c.deleted && !editing && (
          <div className="mt-0.5 -ml-2 flex flex-wrap gap-1">
            {!mine && (
              <Button variant="ghost" size="xs" onClick={onReply}>
                <Reply /> Ответить
              </Button>
            )}
            {c.can_edit && (
              <Button
                variant="ghost"
                size="xs"
                onPointerEnter={preloadDescriptionEditor}
                onClick={() => {
                  setDraft(c.body);
                  setEditing(true);
                }}
              >
                <Pencil /> Изменить
              </Button>
            )}
            {c.can_delete && (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                onClick={() => void remove()}
              >
                <Trash2 /> Удалить
              </Button>
            )}
          </div>
        )}
      </div>
      {confirmDialog}
    </li>
  );
}

function ImageTile({ file, onOpen }: { file: CommentFile; onOpen: () => void }) {
  const url = useTileUrl(TASK_BUCKET, file);
  return (
    <button
      type="button"
      title={file.name}
      className="size-24 overflow-hidden rounded-lg border bg-muted/40"
      onClick={onOpen}
    >
      {url ? (
        <img src={url} alt={file.name} className="size-full object-cover" loading="lazy" />
      ) : (
        <Loader2 className="m-auto size-4 animate-spin text-muted-foreground" />
      )}
    </button>
  );
}

function Composer({
  task,
  me,
  replyTo,
  onCancelReply,
  onSent,
}: {
  task: TaskFull;
  me: string;
  replyTo: TaskComment | null;
  onCancelReply: () => void;
  onSent: (c: TaskComment) => void;
}) {
  const qc = useQueryClient();
  const { name } = usePeople();
  const mentions = useMentionPeople(task, me);
  const fileInput = useRef<HTMLInputElement>(null);
  const handles = useRef(new Map<string, ResumableUpload>());
  const clientId = useRef(crypto.randomUUID());
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  // Новый редактор после отправки — поле пустое.
  const [round, setRound] = useState(0);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const map = handles.current;
    return () => map.forEach((h) => h.cancel(false));
  }, []);
  // «Ответить» открывает поле.
  useEffect(() => {
    if (replyTo) setOpen(true);
  }, [replyTo]);

  const add = (list: File[]) => {
    const room = MAX_FILES - uploads.length;
    if (list.length > room) toast.error(`К комментарию — не больше ${MAX_FILES} файлов`);
    for (const file of list.slice(0, Math.max(room, 0))) {
      const key = crypto.randomUUID();
      const patch = (p: Partial<Upload>) =>
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
      setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
      const h = startResumableUpload(TASK_BUCKET, commentFolder(task.id, me), file, (st) => {
        if (st.status === "uploading") patch({ progress: st.share, waiting: false });
        else if (st.status === "waiting") patch({ progress: st.share, waiting: true });
        else if (st.status === "error") patch({ error: st.message, waiting: false });
        else {
          handles.current.delete(key);
          patch({ progress: 1, file: st.attachment });
        }
      });
      handles.current.set(key, h);
    }
  };

  const removeUpload = (key: string) => {
    handles.current.get(key)?.cancel(true);
    handles.current.delete(key);
    setUploads((l) => l.filter((x) => x.key !== key));
  };

  const loading = uploads.some((u) => !u.file && !u.error);
  const ready = uploads.filter((u) => u.file).map((u) => u.file!);

  const close = () => {
    uploads.forEach((u) => removeUpload(u.key));
    setText("");
    setRound((r) => r + 1);
    setOpen(false);
    onCancelReply();
  };

  const send = async () => {
    if (sending) return;
    if (loading) return void toast.info("Дождитесь загрузки файлов или уберите их");
    if (!text.trim() && !ready.length)
      return void toast.info("Напишите комментарий или приложите файл");
    setSending(true);
    try {
      const c = await addComment(qc, {
        taskId: task.id,
        body: text.trim(),
        replyTo: replyTo?.id ?? null,
        files: ready,
        clientId: clientId.current,
      });
      clientId.current = crypto.randomUUID();
      setText("");
      setRound((r) => r + 1);
      setUploads((l) => l.filter((u) => !u.file));
      onSent(c);
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSending(false);
    }
  };

  if (!open)
    return (
      <button
        type="button"
        className="flex h-10 w-full items-center rounded-lg border border-input bg-background px-3 text-left text-sm text-muted-foreground shadow-xs transition-colors hover:border-ring"
        onPointerEnter={preloadDescriptionEditor}
        onFocus={preloadDescriptionEditor}
        onClick={() => setOpen(true)}
      >
        Напишите комментарий…
      </button>
    );

  return (
    <div
      className="space-y-2"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        add(Array.from(e.dataTransfer.files));
      }}
      // Файл из буфера — вложением, раньше редактора.
      onPasteCapture={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (!files.length) return;
        e.preventDefault();
        e.stopPropagation();
        add(files);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void send();
        }
        if (e.key === "Escape" && !text.trim() && !uploads.length) {
          e.stopPropagation();
          close();
        }
      }}
    >
      {replyTo && (
        <div className="flex items-start gap-2 rounded-md border-l-2 border-chat-accent bg-background px-2 py-1 text-xs">
          <Reply className="mt-0.5 size-3.5 shrink-0 text-chat-accent" />
          <span className="min-w-0 flex-1">
            <span className="font-medium">Ответ: {name(replyTo.author_id ?? "")}</span>
            <span className="block truncate text-muted-foreground">
              {replyPreview({
                id: replyTo.id,
                author_id: replyTo.author_id,
                body: replyTo.body,
                files: replyTo.attachments.length,
                deleted: replyTo.deleted,
              })}
            </span>
          </span>
          <button type="button" aria-label="Не отвечать" onClick={onCancelReply}>
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <DescriptionField
        key={round}
        value=""
        onChange={setText}
        autoFocus
        size="compact"
        label="Комментарий"
        placeholder="Напишите комментарий… @ — упомянуть коллегу"
        mentions={mentions}
      />
      {uploads.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {uploads.map((u) => (
            <span
              key={u.key}
              className={cn(
                "relative flex max-w-56 items-center gap-1.5 overflow-hidden rounded-md border bg-background px-2 py-1 text-xs",
                u.error && "border-destructive text-destructive",
              )}
            >
              {u.waiting ? (
                <WifiOff className="size-3.5 shrink-0 text-amber-600" />
              ) : u.file ? (
                <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                !u.error && <Loader2 className="size-3.5 shrink-0 animate-spin" />
              )}
              <span className="min-w-0 truncate" title={u.error ?? u.name}>
                {u.name}
              </span>
              {!u.file && !u.error && (
                <span className="shrink-0 text-muted-foreground">
                  {u.waiting ? "нет связи" : `${Math.round(u.progress * 100)}%`}
                </span>
              )}
              {u.waiting && (
                <button
                  type="button"
                  aria-label={`Повторить ${u.name}`}
                  onClick={() => handles.current.get(u.key)?.resume()}
                >
                  <RotateCw className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                aria-label={`Убрать ${u.name}`}
                onClick={() => removeUpload(u.key)}
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={uploads.length >= MAX_FILES}
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip className="size-4" /> Файл
        </Button>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={close}>
            Отмена
          </Button>
          <Button size="sm" disabled={sending} onClick={() => void send()}>
            {sending && <Loader2 className="size-4 animate-spin" />}
            Отправить
          </Button>
        </div>
      </div>
      {/* Под кнопкой «Отправить»: в строке с кнопками подсказка не помещалась. */}
      <p className="-mt-1 text-right text-xs text-muted-foreground max-md:hidden">
        Ctrl+Enter — отправить
      </p>
    </div>
  );
}
