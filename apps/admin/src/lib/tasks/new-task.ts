/** Постановка задачи: из сообщения чата и картинки описания, ждущие папки задачи. */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import type { ChatAttachment } from "@/lib/chats/types";
import { uploadPendingImages } from "@/lib/rich-text/pending-images";
import { updateTask } from "@/lib/tasks/data";

/** Сообщение чата, из которого ставят задачу. */
export type TaskFromMessage = {
  chatId: string;
  seq: number;
  text: string;
  authorName: string;
  attachments: ChatAttachment[];
  /** Бакет файлов сообщения. */
  bucket: string;
};

/** Описание из сообщения: текст и ссылка «Сообщение от …». */
export function messageDoc(m: TaskFromMessage): unknown[] {
  const url = `${window.location.origin}/chats/${m.chatId}?m=${m.seq}`;
  const lines = m.text.replace(/\r/g, "").split("\n");
  return [
    ...lines.map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line, styles: {} }] : [],
    })),
    {
      type: "paragraph",
      content: [
        { type: "text", text: `Из чата, автор — ${m.authorName}: `, styles: { italic: true } },
        {
          type: "link",
          href: url,
          content: [{ type: "text", text: "открыть сообщение", styles: {} }],
        },
      ],
    },
  ];
}

/**
 * Картинки описания из окна постановки — в папку каждой поставленной задачи
 * (`kb-media`, `tasks/<задача>/`) и описание целиком следом (задача уже
 * поставлена без них). Не вышло — предупреждение, задача остаётся.
 */
export async function attachDescriptionImages(
  qc: QueryClient,
  tasks: { id: string; number: number }[],
  description: unknown[],
) {
  let failed = 0;
  for (const t of tasks) {
    try {
      const up = await uploadPendingImages(description, `tasks/${t.id}`);
      failed += up.failed;
      await updateTask(qc, t, { description: up.blocks });
    } catch {
      failed++;
    }
  }
  if (failed)
    toast.warning(
      "Задача поставлена, но не все картинки описания загрузились — добавьте их в карточке",
    );
}
