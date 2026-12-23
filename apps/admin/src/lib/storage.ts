import { supabase } from "@/integrations/supabase/client";
import { isHttpUrl } from "@/lib/format";

/**
 * Бакеты Storage для картинок админки. В таблицах хранится ПУТЬ внутри бакета
 * (или полный URL у старых записей), картинку получаем по нему.
 *
 * Все они публичные: адрес картинки постоянный, и браузер берёт её из своего
 * кэша, а не качает при каждом открытии раздела. Фото тренеров и тренировок
 * раньше шли подписанными ссылками на час (новая подпись — новый адрес —
 * загрузка заново, просроченные ссылки — ошибки InvalidJWT в Storage);
 * бакеты публичные и на живой базе (проверено 2026-12-16), клиентское
 * приложение берёт их публичными адресами. Закрытые бакеты (kb-media,
 * body-diagnostics, crm-media) — сюда не добавлять: их показывают
 * подписанными ссылками (createUrlSigner в lib/resumable-upload.ts).
 */
export const STORAGE_BUCKETS = {
  news: { id: "news-media" },
  services: { id: "services-media" },
  memberships: { id: "memberships-media" },
  trainers: { id: "trainer-photos" },
  workouts: { id: "workout-photos" },
  studios: { id: "studio-logos" },
  // Аватарки сотрудников — папка staff/ (db/migrations/…_staff_avatars.sql);
  // в остальных папках — фото клиентов из приложения.
  avatars: { id: "avatars" },
  // Иконки клиентского приложения (lib/app-icons.ts): папка на каждую загрузку.
  appIcons: { id: "app-icons" },
  // Фото раздела «О нас» приложения пакетных клубов, папка about/
  // (db/migrations/2026-10-12_zzzzzz_app_about_page.sql).
  studioPhotos: { id: "studio-photos" },
} as const;

export type StorageBucket = keyof typeof STORAGE_BUCKETS;

/** URL картинки по значению из таблицы (путь в бакете или полный URL). */
function storageUrl(bucket: StorageBucket, value: string | null | undefined) {
  if (!value) return null;
  if (isHttpUrl(value)) return value;
  return (
    supabase.storage.from(STORAGE_BUCKETS[bucket].id).getPublicUrl(value).data.publicUrl ?? null
  );
}

/** То же для компонентов (прежнее имя; запросов к серверу не делает). */
export function useStorageUrl(bucket: StorageBucket, value: string | null | undefined) {
  return storageUrl(bucket, value);
}

/**
 * Загружает файл в бакет в папку `folder` под случайным именем и возвращает
 * путь — его и сохраняем в таблицу.
 *
 * Файл по этому пути больше не меняется (новая картинка — новое имя), поэтому
 * браузер может хранить его год (`cacheControl`; по умолчанию у Supabase —
 * час, и телефоны клиентов перепроверяли фото при каждом заходе). Service
 * worker клиентского приложения на этом же и держит фото у себя
 * (apps/client/public/sw.js). Перезаписывать файл по старому пути нельзя —
 * клиенты так и будут видеть прежний.
 */
export async function uploadToStorage(bucket: StorageBucket, folder: string, file: File) {
  const dot = file.name.lastIndexOf(".");
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "jpg";
  const path = `${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(STORAGE_BUCKETS[bucket].id).upload(path, file, {
    upsert: false,
    cacheControl: "31536000",
    contentType: file.type || (ext === "svg" ? "image/svg+xml" : undefined),
  });
  if (error) throw new Error(error.message);
  return path;
}

/**
 * Квадратная уменьшенная копия картинки (центр, WebP) — для аватарок: в
 * меню и таблице они размером с иконку, оригинал с телефона весил бы мегабайты.
 */
export async function squareImage(file: File, size = 256): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(size, side);
  return drawToWebp(
    bitmap,
    [(bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side],
    out,
    out,
    "avatar",
  );
}

/**
 * Уменьшенная копия фото (WebP, длинная сторона не больше maxSide, пропорции
 * те же) — для фото в приложении: оригинал с камеры весит мегабайты, а
 * телефону клиента хватает ~1600 px.
 */
export async function fitImage(file: File, maxSide = 1600): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  return drawToWebp(
    bitmap,
    [0, 0, bitmap.width, bitmap.height],
    Math.round(bitmap.width * scale),
    Math.round(bitmap.height * scale),
    "photo",
  );
}

async function drawToWebp(
  bitmap: ImageBitmap,
  [sx, sy, sw, sh]: [number, number, number, number],
  width: number,
  height: number,
  name: string,
): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Браузер не умеет обрабатывать картинки");
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.85),
  );
  if (!blob) throw new Error("Не удалось обработать картинку");
  // Без поддержки WebP браузер отдаёт PNG — расширение по факту.
  return new File([blob], blob.type === "image/webp" ? `${name}.webp` : `${name}.png`, {
    type: blob.type,
  });
}
