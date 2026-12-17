/**
 * Картинка нового группового чата или канала: загрузить после создания
 * (db/migrations/2026-12-17_zz_chat_photo.sql).
 */
import { toast } from "sonner";

import { chatErrorText, setChatPhoto } from "./data";
import { uploadChatPhoto } from "./files";

/** Загрузить картинку только что созданному чату; сбой — предупреждение, чат остаётся. */
export async function applyChatPhoto(chatId: string, file: File | null) {
  if (!file) return;
  try {
    await setChatPhoto(chatId, await uploadChatPhoto(chatId, file));
  } catch (e) {
    toast.error(`Чат создан, но картинка не поставилась: ${chatErrorText(e)}`);
  }
}
