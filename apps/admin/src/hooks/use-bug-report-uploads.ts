/**
 * Загрузка скриншотов и видео окна «Сообщить об ошибке»: с докачкой в бакет
 * `bug-reports`, папка — сам человек (lib/bug-reports/files.ts). Показ —
 * components/bug-report-files.tsx.
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import {
  BUG_REPORT_BUCKET,
  bugReportFileKind,
  pickBugReportFiles,
  type BugReportFile,
  type BugReportFileKind,
} from "@/lib/bug-reports/files";
import { startResumableUpload, type ResumableUpload } from "@/lib/resumable-upload";

export type BugReportUpload = {
  key: string;
  name: string;
  size: number;
  kind: BugReportFileKind;
  /** Картинка до загрузки — с устройства. */
  preview?: string;
  progress: number;
  waiting?: boolean;
  error?: string;
  file?: BugReportFile;
};

export function useBugReportUploads() {
  const [items, setItems] = useState<BugReportUpload[]>([]);
  const handles = useRef(new Map<string, ResumableUpload>());
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    const map = handles.current;
    return () => {
      map.forEach((h) => h.cancel(true));
      itemsRef.current.forEach((u) => u.preview && URL.revokeObjectURL(u.preview));
    };
  }, []);

  const add = async (files: File[]) => {
    if (files.length === 0) return;
    const { accepted, problems } = pickBugReportFiles(itemsRef.current.length, files);
    if (problems.length) toast.error(problems.join("\n"));
    if (accepted.length === 0) return;
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user.id;
    if (!uid) {
      toast.error("Не удалось приложить файл: войдите в портал заново");
      return;
    }
    for (const file of accepted) {
      const key = crypto.randomUUID();
      const kind = bugReportFileKind(file.type, file.name) ?? "image";
      const patch = (p: Partial<BugReportUpload>) =>
        setItems((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
      setItems((l) => [
        ...l,
        {
          key,
          name: file.name,
          size: file.size,
          kind,
          preview: kind === "image" ? URL.createObjectURL(file) : undefined,
          progress: 0,
        },
      ]);
      // Скриншот — как есть, байт в байт (мелкий текст на нём должен читаться).
      const h = startResumableUpload(
        BUG_REPORT_BUCKET,
        uid,
        file,
        (s) => {
          if (s.status === "uploading") patch({ progress: s.share, waiting: false });
          else if (s.status === "waiting") patch({ progress: s.share, waiting: true });
          else if (s.status === "error") patch({ error: s.message, waiting: false });
          else {
            handles.current.delete(key);
            patch({ progress: 1, waiting: false, file: s.attachment });
          }
        },
        { image: "file" },
      );
      handles.current.set(key, h);
    }
  };

  const remove = (key: string) => {
    handles.current.get(key)?.cancel(true);
    handles.current.delete(key);
    setItems((l) => {
      const u = l.find((x) => x.key === key);
      if (u?.preview) URL.revokeObjectURL(u.preview);
      return l.filter((x) => x.key !== key);
    });
  };

  const resume = (key: string) => handles.current.get(key)?.resume();

  return {
    items,
    add,
    remove,
    resume,
    /** Загруженные — уходят с сообщением. */
    files: items.flatMap((u) => (u.file ? [u.file] : [])),
    busy: items.some((u) => !u.file && !u.error),
    failed: items.some((u) => !!u.error),
  };
}

export type BugReportUploadsState = ReturnType<typeof useBugReportUploads>;
