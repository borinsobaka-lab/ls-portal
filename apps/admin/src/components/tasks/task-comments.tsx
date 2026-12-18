/**
 * Комментарии задачи (решение владельца 2026-12-17): внутри задачи люди
 * оставляют комментарии, прикладывают файлы и отвечают друг другу — это не
 * чат. Пишет любой, кто видит задачу; о новом комментарии база шлёт
 * уведомление всем участникам задачи (`task.comment`), ответ — и автору
 * комментария. Изменить — автор, удалить — автор, постановщик,
 * руководитель. Файлы — с докачкой (lib/resumable-upload.ts) в папку
 * `<задача>/comments/<я>/`, кнопкой, вставкой Ctrl+V и перетаскиванием.
 * Данные — lib/tasks/comments.ts; `?comment=<id>` (ссылка из уведомления)
 * — прокрутка к комментарию и подсветка.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Reply,
  FileText,
  Loader2,
  Paperclip,
  Pencil,
  RotateCw,
  Send,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { KbImageLightbox, type LightboxImage } from "@/components/kb/image-lightbox";
import { Linkified } from "@/components/linkified";
import { PersonLine } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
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
import { TASK_BUCKET, taskErrorText } from "@/lib/tasks/data";
import type { TaskFull } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const MAX_FILES = 10;

type Upload = {
  key: string;
  name: string;
  progress: number;
  waiting?: boolean;
  error?: string;
  file?: CommentFile;
};

const commentAnchor = (id: string) => `task-comment-${id}`;

function scrollToComment(id: string) {
  document
    .getElementById(commentAnchor(id))
    ?.scrollIntoView({ behavior: "smooth", block: "center" });
}

export function TaskComments({
  task,
  me,
  focusId,
}: {
  task: TaskFull;
  me: string;
  focusId?: string | null;
}) {
  const { items, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } = useTaskComments(
    task.id,
  );
  const [replyTo, setReplyTo] = useState<TaskComment | null>(null);
  const [viewer, setViewer] = useState<LightboxImage[] | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);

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

  // Лента — своя прокрутка, новые внизу (решение владельца 2026-12-18:
  // комментарии всегда на экране сбоку карточки). Первый показ и новый
  // комментарий у низа ленты — к последнему; «Показать более ранние» не
  // сдвигает то, что сейчас на экране.
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const keepFrom = useRef<number | null>(null);
  const lastId = items[items.length - 1]?.id;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (keepFrom.current !== null) {
      el.scrollTop += el.scrollHeight - keepFrom.current;
      keepFrom.current = null;
      return;
    }
    if (atBottom.current && !focusId) el.scrollTop = el.scrollHeight;
  }, [items.length, lastId, isPending, focusId]);
  // Лента появилась на экране (телефон: вкладка «Комментарии») или сменила
  // высоту — у низа ленты остаёмся у последнего.
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current && !focusId) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [focusId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={list}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4 sm:px-5"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isFetchingNextPage}
            onClick={() => {
              keepFrom.current = list.current?.scrollHeight ?? null;
              void fetchNextPage();
            }}
          >
            {isFetchingNextPage && <Loader2 className="size-4 animate-spin" />}
            Показать более ранние
          </Button>
        )}
        {isPending ? (
          <div className="flex h-16 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Комментариев пока нет. Участники задачи получат уведомление о новом комментарии.
          </p>
        ) : (
          <ol className="space-y-4">
            {items.map((c) => (
              <CommentItem
                key={c.id}
                comment={c}
                lit={lit === c.id}
                onReply={() => {
                  setReplyTo(c);
                  composer.current?.focus();
                }}
                onOpenImage={openImage}
              />
            ))}
          </ol>
        )}
      </div>
      <div className="shrink-0 border-t bg-background p-3 sm:px-5">
        <Composer
          task={task}
          me={me}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSent={(c) => {
            setReplyTo(null);
            atBottom.current = true;
            requestAnimationFrame(() => scrollToComment(c.id));
          }}
          inputRef={composer}
        />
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

function CommentItem({
  comment: c,
  lit,
  onReply,
  onOpenImage,
}: {
  comment: TaskComment;
  lit: boolean;
  onReply: () => void;
  onOpenImage: (f: CommentFile) => void;
}) {
  const qc = useQueryClient();
  const { name } = usePeople();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const [busy, setBusy] = useState(false);

  const save = async () => {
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

  return (
    <li
      id={commentAnchor(c.id)}
      className={cn(
        "scroll-mt-24 rounded-lg transition-shadow",
        lit && "ring-2 ring-chat-accent ring-offset-4 ring-offset-card",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <PersonLine id={c.author_id} size="xs" className="font-medium" />
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatDateTime(c.created_at)}
          {c.edited_at && !c.deleted && " · изменён"}
        </span>
      </div>
      <div className="mt-1.5 ml-8 space-y-2">
        {c.reply_to && (
          <button
            type="button"
            className="block w-full max-w-md rounded-md border-l-2 border-chat-accent bg-muted/50 px-2 py-1 text-left text-xs"
            onClick={() => scrollToComment(c.reply_to!.id)}
          >
            <span className="font-medium">{name(c.reply_to.author_id ?? "")}</span>
            <span className="block truncate text-muted-foreground">{replyPreview(c.reply_to)}</span>
          </button>
        )}
        {c.deleted ? (
          <p className="text-sm text-muted-foreground italic">Комментарий удалён</p>
        ) : editing ? (
          <div className="space-y-2">
            <Textarea
              value={draft}
              autoFocus
              rows={3}
              maxLength={10000}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(false);
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
              }}
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => void save()}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                Сохранить
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Отмена
              </Button>
            </div>
          </div>
        ) : (
          c.body && (
            <p className="text-sm break-words whitespace-pre-wrap">
              <Linkified text={c.body} />
            </p>
          )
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
        {!c.deleted && !editing && (
          <div className="-ml-2 flex flex-wrap gap-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={onReply}>
              <Reply className="size-3.5" /> Ответить
            </Button>
            {c.can_edit && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs max-md:h-9"
                onClick={() => {
                  setDraft(c.body);
                  setEditing(true);
                }}
              >
                <Pencil className="size-3.5" /> Изменить
              </Button>
            )}
            {c.can_delete && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs text-muted-foreground max-md:h-9"
                onClick={() => void remove()}
              >
                <Trash2 className="size-3.5" /> Удалить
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
  inputRef,
}: {
  task: TaskFull;
  me: string;
  replyTo: TaskComment | null;
  onCancelReply: () => void;
  onSent: (c: TaskComment) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const qc = useQueryClient();
  const { name } = usePeople();
  const fileInput = useRef<HTMLInputElement>(null);
  const handles = useRef(new Map<string, ResumableUpload>());
  const clientId = useRef(crypto.randomUUID());
  const [text, setText] = useState("");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const map = handles.current;
    return () => map.forEach((h) => h.cancel(false));
  }, []);

  const add = (list: File[]) => {
    const room = MAX_FILES - uploads.length;
    if (list.length > room) toast.error(`К комментарию — не больше ${MAX_FILES} файлов`);
    for (const file of list.slice(0, Math.max(room, 0))) {
      const key = crypto.randomUUID();
      const patch = (p: Partial<Upload>) =>
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
      setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
      const h = startResumableUpload(TASK_BUCKET, commentFolder(task.id, me), file, (s) => {
        if (s.status === "uploading") patch({ progress: s.share, waiting: false });
        else if (s.status === "waiting") patch({ progress: s.share, waiting: true });
        else if (s.status === "error") patch({ error: s.message, waiting: false });
        else {
          handles.current.delete(key);
          patch({ progress: 1, file: s.attachment });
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
  const canSend = !sending && !loading && (text.trim().length > 0 || ready.length > 0);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const c = await addComment(qc, {
        taskId: task.id,
        body: text,
        replyTo: replyTo?.id ?? null,
        files: ready,
        clientId: clientId.current,
      });
      clientId.current = crypto.randomUUID();
      setText("");
      setUploads((l) => l.filter((u) => !u.file));
      onSent(c);
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="space-y-2 rounded-lg border border-input bg-field p-2 transition-colors focus-within:border-ring focus-within:bg-background"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        add(Array.from(e.dataTransfer.files));
      }}
    >
      {replyTo && (
        <div className="flex items-start gap-2 rounded-md border-l-2 border-chat-accent bg-muted/50 px-2 py-1 text-xs">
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
      <Textarea
        ref={inputRef}
        value={text}
        rows={2}
        maxLength={10000}
        placeholder="Написать комментарий…"
        className="min-h-16 resize-y border-0 bg-transparent shadow-none focus-visible:bg-transparent focus-visible:ring-0"
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) {
            e.preventDefault();
            add(files);
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          // На телефоне Enter — новая строка, отправка — кнопкой.
          if (window.matchMedia("(pointer: coarse)").matches) return;
          e.preventDefault();
          void send();
        }}
      />
      {uploads.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {uploads.map((u) => (
            <span
              key={u.key}
              className={cn(
                "relative flex max-w-56 items-center gap-1.5 overflow-hidden rounded-md border bg-muted/40 px-2 py-1 text-xs",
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
        <span className="text-xs text-muted-foreground max-md:hidden">
          Enter — отправить, Shift+Enter — новая строка
        </span>
        <Button size="sm" className="ml-auto" disabled={!canSend} onClick={() => void send()}>
          {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          Отправить
        </Button>
      </div>
    </div>
  );
}
