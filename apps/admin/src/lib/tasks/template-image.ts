/**
 * Картинка шаблона задачи (db/migrations/2026-12-25_zzzz_task_template_image.sql):
 * квадрат 512 px WebP в своей папке закрытого бакета файлов задач. Возвращает
 * путь — его сохраняет `task_template_save` (поле `image`).
 */
import { supabase } from "@/integrations/supabase/client";
import { squareImage } from "@/lib/storage";
import { TASK_BUCKET } from "@/lib/tasks/data";

export const TEMPLATE_IMAGE_SIZE = 512;

export async function uploadTemplateImage(me: string, file: File): Promise<string> {
  const square = await squareImage(file, TEMPLATE_IMAGE_SIZE).catch(() => {
    throw new Error("выберите картинку PNG, JPG или WebP");
  });
  const path = `new/${me}/template-${crypto.randomUUID()}.webp`;
  const { error } = await supabase.storage
    .from(TASK_BUCKET)
    .upload(path, square, { upsert: false, contentType: "image/webp" });
  if (error) throw new Error(error.message);
  return path;
}
