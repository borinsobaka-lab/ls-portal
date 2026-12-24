import { useCallback, useEffect, useRef, useState } from "react";

import {
  startResumableUpload,
  type ResumableUpload,
  type UploadedFile,
} from "@/lib/resumable-upload";
import { TASK_BUCKET } from "@/lib/tasks/data";

export type TaskUpload = {
  key: string;
  name: string;
  size: number;
  progress: number;
  done?: UploadedFile;
  error?: string;
  waiting?: boolean;
};

/**
 * Файлы, пока задачи или шаблона ещё нет: грузятся в `new/<человек>/` и ждут
 * записи. Файл шаблона (`addStored`) не копируется — у задачи та же ссылка.
 */
export function useTaskUploads(me: string, initial: UploadedFile[] = []) {
  const stored = (files: UploadedFile[]): TaskUpload[] =>
    files.map((f) => ({ key: f.path, name: f.name, size: f.size, progress: 1, done: f }));
  const [uploads, setUploads] = useState<TaskUpload[]>(() => stored(initial));
  const handles = useRef(new Map<string, ResumableUpload>());
  useEffect(() => {
    const map = handles.current;
    return () => map.forEach((h) => h.cancel(false));
  }, []);

  const add = useCallback(
    (files: File[]) => {
      if (!me) return;
      for (const file of files) {
        const key = crypto.randomUUID();
        const patch = (p: Partial<TaskUpload>) =>
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
        setUploads((u) => [...u, { key, name: file.name, size: file.size, progress: 0 }]);
        const h = startResumableUpload(TASK_BUCKET, `new/${me}`, file, (s) => {
          if (s.status === "uploading") patch({ progress: s.share, waiting: false });
          else if (s.status === "waiting") patch({ progress: s.share, waiting: true });
          else if (s.status === "done") patch({ progress: 1, done: s.attachment, waiting: false });
          else patch({ error: s.message, waiting: false });
        });
        handles.current.set(key, h);
      }
    },
    [me],
  );
  /** Готовые файлы: `drop` — убрать прежние с этими путями (сменили шаблон). */
  const addStored = (files: UploadedFile[], drop: UploadedFile[] = []) => {
    const gone = new Set([...drop, ...files].map((f) => f.path));
    setUploads((u) => [...u.filter((x) => !x.done || !gone.has(x.done.path)), ...stored(files)]);
  };
  const remove = (key: string) => {
    handles.current.get(key)?.cancel();
    handles.current.delete(key);
    setUploads((u) => u.filter((x) => x.key !== key));
  };
  const resume = (key: string) => handles.current.get(key)?.resume();
  /** Файлы записаны (в задачу или шаблон): убрать с экрана — не значит стереть. */
  const keep = () => {
    for (const u of uploads) if (u.done) handles.current.delete(u.key);
  };
  return {
    uploads,
    add,
    addStored,
    remove,
    resume,
    keep,
    files: uploads.flatMap((u) => (u.done ? [u.done] : [])),
    pending: uploads.some((u) => !u.done),
  };
}
