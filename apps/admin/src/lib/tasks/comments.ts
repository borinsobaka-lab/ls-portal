/**
 * Комментарии задачи (решение владельца 2026-12-17: у задачи — не чат, а
 * комментарии с файлами и ответами). Схема —
 * db/migrations/2026-12-17_zzzzzzz_task_comments_no_chats.sql: RPC
 * `task_comments`, `task_comment_add` / `_edit` / `_delete`; файлы — бакет
 * task-files, папка `<задача>/comments/<автор>/`. Ключ кэша —
 * `["tasks", "comments", taskId]`: событие Realtime «task» обновляет его
 * (invalidateTaskEvent).
 */
import { useInfiniteQuery, type InfiniteData, type QueryClient } from "@tanstack/react-query";

import { playSound } from "@/lib/sounds";
import type { UploadedFile } from "@/lib/resumable-upload";

import { markOwnRefresh, taskRpc } from "./data";

export type CommentFile = UploadedFile;

export type TaskComment = {
  id: string;
  task_id: string;
  author_id: string | null;
  body: string;
  attachments: CommentFile[];
  reply_to: {
    id: string;
    author_id: string | null;
    body: string;
    files: number;
    deleted: boolean;
  } | null;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
  can_edit: boolean;
  can_delete: boolean;
};

type Page = { items: TaskComment[]; has_more: boolean };

const commentsKey = (taskId: string) => ["tasks", "comments", taskId] as const;

/** Папка файлов своих комментариев к задаче. */
export const commentFolder = (taskId: string, me: string) => `${taskId}/comments/${me}`;

/** Лента: последние 100, раньше — «Показать более ранние». Порядок — от старых к новым. */
export function useTaskComments(taskId: string) {
  const q = useInfiniteQuery({
    queryKey: commentsKey(taskId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      taskRpc<Page>("task_comments", { p_task: taskId, p_before: pageParam, p_limit: 100 }),
    getNextPageParam: (last) => (last.has_more ? (last.items[0]?.created_at ?? null) : null),
    meta: { errorMessage: "Не удалось загрузить комментарии" },
  });
  const pages = q.data?.pages ?? [];
  // Страницы идут от новых к старым, внутри страницы — от старых к новым.
  const items = pages
    .slice()
    .reverse()
    .flatMap((p) => p.items);
  return { ...q, items };
}

/** Новый или изменённый комментарий — сразу в кэш (последняя страница — первая в списке). */
function putComment(qc: QueryClient, c: TaskComment) {
  qc.setQueryData<InfiniteData<Page, string | null>>(commentsKey(c.task_id), (d) => {
    if (!d) return d;
    let found = false;
    const pages = d.pages.map((p) => ({
      ...p,
      items: p.items.map((x) => {
        if (x.id !== c.id) return x;
        found = true;
        return c;
      }),
    }));
    if (!found && pages.length) pages[0] = { ...pages[0], items: [...pages[0].items, c] };
    return { ...d, pages };
  });
}

export async function addComment(
  qc: QueryClient,
  p: {
    taskId: string;
    body: string;
    replyTo: string | null;
    files: CommentFile[];
    clientId: string;
  },
) {
  // Списки комментарий не перезапрашивает — их обновит его же событие.
  markOwnRefresh(0);
  const c = await taskRpc<TaskComment>("task_comment_add", {
    p_task: p.taskId,
    p_body: p.body,
    p_reply_to: p.replyTo,
    p_files: p.files,
    p_client_id: p.clientId,
  });
  putComment(qc, c);
  void playSound("send");
  void qc.invalidateQueries({ queryKey: ["tasks", "card"] });
  return c;
}

export async function editComment(qc: QueryClient, id: string, body: string) {
  const c = await taskRpc<TaskComment>("task_comment_edit", { p_id: id, p_body: body });
  putComment(qc, c);
  return c;
}

export async function deleteComment(qc: QueryClient, taskId: string, id: string) {
  markOwnRefresh(0);
  await taskRpc("task_comment_delete", { p_id: id });
  await qc.invalidateQueries({ queryKey: commentsKey(taskId) });
  void qc.invalidateQueries({ queryKey: ["tasks", "card"] });
}

/** Короткая подпись ответа: текст или «Файл», удалённый — «Комментарий удалён». */
export function replyPreview(r: NonNullable<TaskComment["reply_to"]>): string {
  if (r.deleted) return "Комментарий удалён";
  // Комментарий — Markdown (2026-12-18): в цитате — без разметки.
  const text = r.body
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+] \[[ xX]\]|[-*+]|\d+\.|#{1,6}|>)\s+/gm, "")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text) return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  return r.files > 1 ? `Файлы: ${r.files}` : "Файл";
}
