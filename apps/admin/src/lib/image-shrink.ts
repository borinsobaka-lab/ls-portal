/**
 * Обработка картинок перед загрузкой — одна на портал (база знаний, чаты,
 * задачи; решение владельца 2026-12-15).
 *
 * • **Сжатие** (`shrinkImage`, режим «фото»): JPEG / PNG / WebP / BMP больше
 *   300 КБ — до 2000 px по длинной стороне в WebP. Снимок с телефона на 3–5 МБ
 *   становится 200–400 КБ. Копия не легче или браузер картинку не раскодировал
 *   (незнакомый формат, не хватило памяти на слабом телефоне) — уходит
 *   оригинал: отправка из-за картинки не срывается. GIF (анимация), SVG и
 *   прочее — как есть.
 * • **Миниатюра** (`prepareImage`): маленькая копия для плитки — до 480 px,
 *   WebP, ~20–40 КБ; лежит рядом с файлом (`thumbPath`). Плитка в ленте грузит
 *   её, а не файл. Делается и картинке, отправленной файлом (сам файл при
 *   этом не меняется ни на байт).
 *
 * Поворот снимков с телефона (EXIF) учитывает раскодирование: и копия, и
 * миниатюра — уже повёрнутые, размеры — как картинку видит человек.
 *
 * Решения без браузера (сжимать ли, имена, размеры) — отдельными функциями,
 * тесты — image-shrink.test.ts.
 */

/** Картинки, которые сжимаем (GIF — нет: анимация пропала бы). */
const SHRINK_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/bmp"]);
/** Меньше этого не трогаем: схема или скриншот уже лёгкие. */
export const SHRINK_FROM_BYTES = 300 * 1024;
/** Длинная сторона сжатой картинки — с запасом на широкий экран. */
export const SHRINK_MAX_SIDE = 2000;

/** Картинки, которым делаем миниатюру (GIF в плитке играет сам, SVG лёгкий). */
const THUMB_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/avif",
  "image/heic",
  "image/heif",
]);
/** Длинная сторона миниатюры: плитка в ленте — до 384 px, с запасом на плотный экран. */
export const THUMB_MAX_SIDE = 480;
/** Файл легче этого сам годится в плитку — миниатюра не нужна. */
export const THUMB_FROM_BYTES = 60 * 1024;
/** Тяжелее этого не раскодируем: памяти телефона не хватит, а ждать долго. */
export const DECODE_MAX_BYTES = 60 * 1024 * 1024;
/** Сколько ждём раскодирование: дольше — уходит оригинал. */
const DECODE_TIMEOUT_MS = 20_000;

const SHRINK_QUALITY = 0.85;
const THUMB_QUALITY = 0.75;

/**
 * Как поступить с картинкой: `photo` — сжать и сделать миниатюру, `file` —
 * оригинал байт в байт плюс миниатюра, `none` — не трогать (голосовое).
 */
export type ImageMode = "photo" | "file" | "none";

export type ImageBox = { width: number; height: number };

/** Сжимаем ли файл в режиме «фото». */
export function shouldShrink(type: string, size: number): boolean {
  return SHRINK_TYPES.has(type) && size >= SHRINK_FROM_BYTES;
}

/** Пробуем ли раскодировать файл ради миниатюры и размеров. */
export function canThumb(type: string, size: number): boolean {
  return THUMB_TYPES.has(type) && size > 0 && size <= DECODE_MAX_BYTES;
}

/** Нужна ли миниатюра сохраняемому файлу: лёгкий и маленький показываем сам. */
export function needsThumb(storedSize: number): boolean {
  return storedSize > THUMB_FROM_BYTES;
}

/** Вписать в квадрат `maxSide` с теми же пропорциями; меньшую не растягиваем. */
export function fitSize(width: number, height: number, maxSide: number): ImageBox {
  const long = Math.max(width, height);
  if (!(long > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxSide / long);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const EXT_BY_TYPE: Record<string, string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
};

/** Имя сжатой копии: то же, расширение — по формату копии. */
export function shrunkName(name: string, type: string): string {
  const base = name.replace(/\.[^.]+$/, "") || "image";
  return `${base}.${EXT_BY_TYPE[type] ?? "png"}`;
}

/**
 * Путь миниатюры — рядом с файлом, в той же папке бакета:
 * `<папка>/<имя>.thumb.webp`. Один и тот же для одного файла: докачка после
 * перезагрузки страницы не плодит миниатюры.
 */
export function thumbPath(path: string, type: string): string {
  const slash = path.lastIndexOf("/");
  const folder = path.slice(0, slash + 1);
  const base = path.slice(slash + 1).replace(/\.[^.]+$/, "") || "image";
  return `${folder}${base}.thumb.${EXT_BY_TYPE[type] ?? "webp"}`;
}

/** Путь для плитки: миниатюра, а у старых файлов без неё — сам файл. */
export function tilePath(file: { path: string; thumb?: string | null }): string {
  return file.thumb || file.path;
}

/**
 * Пропорции одиночной плитки в ленте: по размерам картинки, но не уже 1:2 и
 * не шире 5:2 — место занято до загрузки, лента не прыгает. Размеры
 * неизвестны (старое сообщение, формат не раскодировался) — 4:3.
 */
export function tileRatio(file: { width?: number | null; height?: number | null }): number {
  const ratio = file.width && file.height ? file.width / file.height : 4 / 3;
  return Math.min(Math.max(ratio, 0.5), 2.5);
}

/** Что уходит в хранилище и что знаем о картинке. */
export type PreparedImage = {
  /** Сохраняемый файл: у фото — сжатая копия, иначе — тот же объект, что пришёл. */
  file: File;
  /** Миниатюра (нет — не картинка, не раскодировалась или не нужна). */
  thumb: Blob | null;
  /** Размеры сохраняемой картинки, как её видит человек. */
  width?: number;
  height?: number;
};

// ---- Браузер ------------------------------------------------------------------

type Decoded = { source: CanvasImageSource; width: number; height: number; close: () => void };

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Картинка раскодируется слишком долго")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: Error) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function decodeViaElement(file: Blob): Promise<Decoded> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("Пустая картинка");
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/**
 * Раскодировать с поворотом по EXIF. `createImageBitmap` — быстрее и не
 * держит DOM; не справился (старый Safari, HEIC) — через `<img>`: тот
 * поворачивает снимок сам.
 */
async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      // ниже — через <img>
    }
  }
  return decodeViaElement(file);
}

let webpEncoder: boolean | null = null;
/** Умеет ли браузер сохранять WebP (Safari — нет: отдаёт PNG). */
function canEncodeWebp(): boolean {
  if (webpEncoder === null) {
    try {
      const probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      webpEncoder = probe.toDataURL("image/webp").startsWith("data:image/webp");
    } catch {
      webpEncoder = false;
    }
  }
  return webpEncoder;
}

function draw(source: CanvasImageSource, box: ImageBox, opaque: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = box.width;
  canvas.height = box.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Браузер не умеет обрабатывать картинки");
  if (opaque) {
    // JPEG без прозрачности: под прозрачным — белое, а не чёрное.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, box.width, box.height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, box.width, box.height);
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Не удалось обработать картинку"))),
      type,
      quality,
    ),
  );
}

export type ShrinkOptions = {
  /**
   * Браузер не сохраняет WebP (Safari): снимок без прозрачности (JPEG, BMP) —
   * в JPEG. Без этого там выходит PNG, он тяжелее снимка, и уходит оригинал.
   */
  jpegFallback?: boolean;
};

/** Формат сжатой копии. */
function shrinkFormat(sourceType: string, opts: ShrinkOptions): string {
  if (canEncodeWebp()) return "image/webp";
  const opaqueSource = sourceType === "image/jpeg" || sourceType === "image/bmp";
  return opts.jpegFallback && opaqueSource ? "image/jpeg" : "image/png";
}

async function shrinkDecoded(
  file: File,
  decoded: Decoded,
  opts: ShrinkOptions,
): Promise<{ file: File; box: ImageBox } | null> {
  const box = fitSize(decoded.width, decoded.height, SHRINK_MAX_SIDE);
  const type = shrinkFormat(file.type, opts);
  const canvas = draw(decoded.source, box, type === "image/jpeg");
  const blob = await toBlob(canvas, type, SHRINK_QUALITY);
  canvas.width = canvas.height = 0;
  if (blob.size >= file.size) return null;
  return {
    // Дата — как у оригинала: тот же снимок после перезагрузки страницы
    // докачается (отпечаток загрузки — имя, размер, дата).
    file: new File([blob], shrunkName(file.name, blob.type), {
      type: blob.type,
      lastModified: file.lastModified,
    }),
    box,
  };
}

/**
 * Сжатая копия картинки или сам файл, если сжимать нечего или не вышло.
 * База знаний берёт её как есть (`shrinkKbImage`).
 */
export async function shrinkImage(file: File, opts: ShrinkOptions = {}): Promise<File> {
  if (!shouldShrink(file.type, file.size)) return file;
  let decoded: Decoded | null = null;
  try {
    decoded = await withTimeout(decode(file), DECODE_TIMEOUT_MS);
    return (await shrinkDecoded(file, decoded, opts))?.file ?? file;
  } catch {
    return file;
  } finally {
    decoded?.close();
  }
}

/**
 * Подготовить файл к загрузке: сжатая копия (только `photo`), миниатюра и
 * размеры. Никогда не падает: что не получилось — того просто нет, файл
 * уходит как пришёл.
 */
export async function prepareImage(original: File, mode: ImageMode): Promise<PreparedImage> {
  const asIs: PreparedImage = { file: original, thumb: null };
  if (mode === "none" || typeof document === "undefined") return asIs;
  const shrink = mode === "photo" && shouldShrink(original.type, original.size);
  if (!shrink && !canThumb(original.type, original.size)) return asIs;
  if (original.size > DECODE_MAX_BYTES) return asIs;

  let decoded: Decoded | null = null;
  try {
    decoded = await withTimeout(decode(original), DECODE_TIMEOUT_MS);
  } catch {
    return asIs;
  }
  try {
    let file = original;
    let box: ImageBox = { width: decoded.width, height: decoded.height };
    if (shrink) {
      try {
        const small = await shrinkDecoded(original, decoded, { jpegFallback: true });
        if (small) {
          file = small.file;
          box = small.box;
        }
      } catch {
        // сжать не вышло — оригинал; миниатюру всё равно пробуем
      }
    }
    let thumb: Blob | null = null;
    if (needsThumb(file.size)) {
      try {
        const type = canEncodeWebp() ? "image/webp" : "image/jpeg";
        const canvas = draw(
          decoded.source,
          fitSize(decoded.width, decoded.height, THUMB_MAX_SIDE),
          type === "image/jpeg",
        );
        const blob = await toBlob(canvas, type, THUMB_QUALITY);
        canvas.width = canvas.height = 0;
        // Миниатюра тяжелее половины файла ничего не экономит.
        if (blob.size * 2 <= file.size) thumb = blob;
      } catch {
        thumb = null;
      }
    }
    return { file, thumb, width: box.width, height: box.height };
  } finally {
    decoded.close();
  }
}
