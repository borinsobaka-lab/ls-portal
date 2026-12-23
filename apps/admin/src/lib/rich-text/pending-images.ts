/**
 * Картинки в описании задачи (решение владельца 2026-12-18, по образцу его
 * таск-трекера): кнопка «Картинка», вставка из буфера и перетаскивание в
 * редакторе описания (`components/description-images.tsx`).
 *
 * Картинка, которая ещё не легла в хранилище, стоит в документе блоком
 * BlockNote `image` с адресом `pending:<id>`: её файл и временный адрес
 * (blob) — здесь, в памяти вкладки. В карточке задачи файл сразу грузится в
 * папку задачи (`kb-media`, `tasks/<задача>/`) и адрес меняется на
 * `kbfile:…`; в окне постановки задачи ещё нет — картинки ждут здесь и
 * уходят в папку задачи сразу после её создания (`uploadPendingImages`).
 */
import { isKbFile, resolveKbFileUrl, uploadKbFile } from "@/lib/kb/files";

export const PENDING_IMAGE_PREFIX = "pending:";

/** `waiting` — ждёт создания задачи, загрузка ещё не началась (без колёсика). */
type Pending = { file: File; url: string; failed?: boolean; waiting?: boolean };

const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

/** Запомнить файл картинки; вернуть адрес для блока (`pending:<id>`). */
export function addPendingImage(id: string, file: File, waiting = false): string {
  pending.set(id, { file, url: URL.createObjectURL(file), waiting });
  emit();
  return PENDING_IMAGE_PREFIX + id;
}

/** Картинка загружена (или нет) — убрать из ожидания. */
export function finishPendingImage(id: string, failed = false): void {
  const p = pending.get(id);
  if (!p) return;
  if (failed) pending.set(id, { ...p, failed: true });
  // Временный адрес не отзываем: картинка на экране показывает его, пока
  // не придёт подписанная ссылка на загруженный файл.
  else pending.delete(id);
  emit();
}

export function pendingImage(id: string): Pending | undefined {
  return pending.get(id);
}

/** Подписка на изменения (useSyncExternalStore). */
export function subscribePendingImages(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const pendingId = (url: unknown) =>
  typeof url === "string" && url.startsWith(PENDING_IMAGE_PREFIX)
    ? url.slice(PENDING_IMAGE_PREFIX.length)
    : null;

type Block = { type?: unknown; props?: Record<string, unknown>; children?: unknown[] };

function mapBlocks(blocks: unknown[], fn: (b: Block) => Block | null): unknown[] {
  const out: unknown[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") {
      out.push(raw);
      continue;
    }
    const b = fn(raw as Block);
    if (!b) continue;
    out.push(Array.isArray(b.children) ? { ...b, children: mapBlocks(b.children, fn) } : b);
  }
  return out;
}

/** Есть ли в описании картинки, ждущие загрузки. */
export function hasPendingImages(blocks: unknown[] | null | undefined): boolean {
  let found = false;
  mapBlocks(blocks ?? [], (b) => {
    if (b.type === "image" && pendingId(b.props?.url)) found = true;
    return b;
  });
  return found;
}

/** Есть ли в описании картинки и вложения из хранилища (`kbfile:`). */
export function descriptionHasFiles(blocks: unknown[]): boolean {
  return JSON.stringify(blocks).includes('"kbfile:');
}

/** Описание без ждущих картинок — то, что можно записать до их загрузки. */
export function withoutPendingImages(blocks: unknown[]): unknown[] {
  return mapBlocks(blocks, (b) => (b.type === "image" && pendingId(b.props?.url) ? null : b));
}

/**
 * Описание без файлов вообще — для шаблона задачи: картинки и вложения лежат
 * в папке своей задачи и чужому не откроются.
 */
export function withoutDescriptionFiles(blocks: unknown[]): unknown[] {
  return mapBlocks(withoutPendingImages(blocks), (b) =>
    JSON.stringify(b.props ?? {}).includes('"kbfile:') ? null : b,
  );
}

/**
 * Описание для копии задачи: картинки скачиваются и ждут новой задачи, как
 * только что вставленные (файлы лежат в папке исходной и её участникам).
 * Прочие вложения прежнего редактора и недоступные картинки выпадают — их
 * число в `lost`.
 */
export async function copyDescriptionImages(
  blocks: unknown[],
): Promise<{ blocks: unknown[]; lost: number }> {
  const urls = new Set<string>();
  mapBlocks(blocks, (b) => {
    if (b.type === "image" && isKbFile(String(b.props?.url ?? ""))) urls.add(String(b.props!.url));
    return b;
  });
  const copies = new Map<string, string>();
  await Promise.all(
    [...urls].map(async (url) => {
      try {
        const res = await fetch(await resolveKbFileUrl(url));
        if (!res.ok) return;
        const blob = await res.blob();
        const name = decodeURIComponent(url.split("/").pop() ?? "image");
        const file = new File([blob], name, { type: blob.type });
        copies.set(url, addPendingImage(crypto.randomUUID(), file, true));
      } catch {
        // ниже — выпадет из описания
      }
    }),
  );
  let lost = 0;
  const out = mapBlocks(blocks, (b) => {
    if (!JSON.stringify(b.props ?? {}).includes('"kbfile:')) return b;
    const copy = b.type === "image" ? copies.get(String(b.props?.url)) : undefined;
    if (copy) return { ...b, props: { ...b.props, url: copy } };
    lost++;
    return null;
  });
  return { blocks: out, lost };
}

/**
 * Загрузить ждущие картинки описания в папку (`tasks/<задача>`) и вернуть
 * описание с адресами `kbfile:…`. Не загрузилась — картинка выпадает из
 * описания, а число таких — в `failed`.
 */
export async function uploadPendingImages(
  blocks: unknown[],
  folder: string,
): Promise<{ blocks: unknown[]; failed: number }> {
  const ids = new Set<string>();
  mapBlocks(blocks, (b) => {
    const id = b.type === "image" ? pendingId(b.props?.url) : null;
    if (id) ids.add(id);
    return b;
  });
  const urls = new Map<string, string>();
  for (const id of ids) {
    const p = pending.get(id);
    if (!p) continue;
    try {
      urls.set(id, await uploadKbFile(folder, p.file));
    } catch {
      // ниже — выпадет из описания
    }
  }
  let failed = 0;
  const out = mapBlocks(blocks, (b) => {
    const id = b.type === "image" ? pendingId(b.props?.url) : null;
    if (!id) return b;
    const url = urls.get(id);
    if (!url) {
      failed++;
      return null;
    }
    return { ...b, props: { ...b.props, url } };
  });
  return { blocks: out, failed };
}
