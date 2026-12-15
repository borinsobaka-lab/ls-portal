/**
 * Файлы чатов — закрытый бакет `chat-files`, папка — id чата
 * (`<чат>/<uuid>.<расширение>`; имя файла — в сообщении). Загрузка с
 * докачкой и показ — общие с задачами (lib/resumable-upload.ts).
 *
 * Картинки (решение владельца 2026-12-15, lib/image-shrink.ts): отправленная
 * «как фото» сжимается, «как файл» — уходит оригиналом байт в байт (макеты —
 * бриф, боль № 10); в обоих случаях рядом кладётся миниатюра для плитки.
 */
import {
  downloadStorageFile,
  FileTooLarge,
  formatFileSize,
  MAX_FILE_BYTES,
  signedFileUrl,
  startResumableUpload,
  useSignedFileUrl,
  useTileUrl,
  type ResumableUpload,
  type UploadOptions,
  type UploadState,
} from "@/lib/resumable-upload";
import type { ChatAttachment } from "./types";

export const CHAT_BUCKET = "chat-files";
export const CHAT_MAX_FILE_BYTES = MAX_FILE_BYTES;

export { formatFileSize };
export { FileTooLarge as ChatFileTooLarge };
export type ChatUploadState = UploadState;
export type ChatUpload = ResumableUpload;

/** Как отправляют: «Фото» (сжать) или «Файл» (как есть). */
export type ChatSendAs = "photo" | "file";

/**
 * Что делать с файлом без явного выбора (вставка, перетаскивание): картинка —
 * фото, остальное — файл. Выбран «Файл» — всегда файл; выбрано «Фото», а
 * попалась не картинка — файл.
 */
export function chatSendAs(type: string, chosen?: ChatSendAs): ChatSendAs {
  if (chosen === "file") return "file";
  return type.startsWith("image/") ? "photo" : "file";
}

/**
 * Загрузка файла в чат — с докачкой; итог — вложение сообщения (у картинки —
 * с миниатюрой и размерами). `image`: `photo` — сжать, `file` — как есть,
 * `none` — не трогать (голосовое).
 */
export const startChatUpload = (
  chatId: string,
  file: File,
  onState: (s: UploadState) => void,
  options: UploadOptions = {},
) => startResumableUpload(CHAT_BUCKET, chatId, file, onState, options);

export const chatFileUrl = (path: string, download?: string) =>
  signedFileUrl(CHAT_BUCKET, path, download);

export const useChatFileUrl = (path: string | null | undefined) =>
  useSignedFileUrl(CHAT_BUCKET, path);

/** Ссылка для плитки: миниатюра, у старых сообщений без неё — сам файл. */
export const useChatTileUrl = (file: ChatAttachment | null | undefined) =>
  useTileUrl(CHAT_BUCKET, file);

/** Скачать под исходным именем. */
export const downloadChatFile = (a: ChatAttachment) => downloadStorageFile(CHAT_BUCKET, a);
