/**
 * Загрузка файлов в закрытые бакеты портала с докачкой (протокол TUS,
 * `/storage/v1/upload/resumable` Supabase Storage, библиотека tus-js-client
 * — отдельным чанком): файл уходит кусками по 6 МБ (так требует Storage),
 * обрыв связи — повторы с паузой, без сети — «нет связи» и продолжение по
 * `online`, таймеру или «Повторить» с принятого сервером места. Адрес
 * незаконченной загрузки хранится в localStorage (отпечаток — имя, размер,
 * дата файла): тот же файл в ту же папку после перезагрузки страницы
 * докачивается. Нет TUS на сервере (404/405 на создании или первый запрос
 * не проходит при живой сети — прокси) — одним запросом, без докачки.
 * Берут чаты (`chat-files`) и задачи (`task-files`).
 *
 * Картинки (lib/image-shrink.ts) — до начала загрузки: в режиме `photo`
 * уходит сжатая копия, в режиме `file` (по умолчанию) — оригинал байт в байт;
 * в обоих рядом кладётся миниатюра для плитки (`thumb` в итоге), её грузим
 * одним запросом параллельно с файлом. Не вышло с миниатюрой — файл всё
 * равно принят, плитка покажет его сам.
 *
 * Показ — подписанные ссылки на час: подписываются пачкой и хранятся на
 * устройстве до конца срока (`createUrlSigner`).
 */
import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/integrations/supabase/env";
import { prepareImage, thumbPath, type ImageMode } from "@/lib/image-shrink";
import { formatFileSize } from "@/lib/kb/files";

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
const SIGNED_TTL_S = 3600;
/** Storage принимает куски TUS ровно по 6 МБ (последний — меньше). */
const TUS_CHUNK = 6 * 1024 * 1024;
const RETRY_DELAYS = [0, 1000, 3000, 5000, 10_000, 20_000];

export { formatFileSize };

export class FileTooLarge extends Error {}

export type UploadedFile = {
  path: string;
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  /** Миниатюра картинки для плитки — путь в том же бакете, рядом с файлом. */
  thumb?: string;
};

export type UploadOptions = {
  /** Как поступить с картинкой (lib/image-shrink.ts); по умолчанию — `file`. */
  image?: ImageMode;
  /** Готовая миниатюра (первый кадр кружочка) — для файла, который не картинка. */
  thumb?: Blob | null;
  /**
   * Файл подготовлен (до начала загрузки): что уйдёт в хранилище и
   * миниатюра — для превью и подписи у файла.
   */
  onPrepared?: (prepared: { file: File; thumb: Blob | null }) => void;
};

/** Состояние загрузки для полосы у файла. */
export type UploadState =
  | { status: "uploading"; share: number }
  /** Связь пропала — продолжим сами, когда появится (или по «Повторить»). */
  | { status: "waiting"; share: number }
  | { status: "done"; attachment: UploadedFile }
  | { status: "error"; message: string };

export type ResumableUpload = {
  /** Продолжить после ошибки или паузы — с места, принятого сервером. */
  resume: () => void;
  /**
   * Остановить. `forget` — убрать и с сервера (файл убрали); без него
   * недокачанное остаётся: тот же файл в эту папку докачается.
   */
  cancel: (forget?: boolean) => void;
};

function extOf(name: string): string {
  return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "bin";
}

async function accessToken(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? SUPABASE_ANON_KEY;
}

/** Пути, которые сейчас качаются в этой вкладке: один файл дважды — две загрузки. */
const active = new Set<string>();

/**
 * Начать загрузку файла в папку бакета. Ход — в `onState`; итог (путь,
 * имя, тип, размер, у картинки — размеры) — состояние `done`.
 */
export function startResumableUpload(
  bucket: string,
  folder: string,
  original: File,
  onState: (s: UploadState) => void,
  options: UploadOptions = {},
): ResumableUpload {
  let stopped = false;
  let resumeNow: (() => void) | null = null;
  let abortNow: ((forget: boolean) => void) | null = null;
  let path = "";
  const report = (s: UploadState) => {
    if (!stopped) onState(s);
  };
  const finish = (s: UploadState) => {
    active.delete(path);
    report(s);
  };

  void (async () => {
    report({ status: "uploading", share: 0 });
    const [tus, prepared] = await Promise.all([
      import("tus-js-client"),
      original.size > MAX_FILE_BYTES
        ? { file: original, thumb: null, width: undefined, height: undefined }
        : prepareImage(original, options.image ?? "file"),
    ]);
    const file = prepared.file;
    const thumb = prepared.thumb ?? options.thumb ?? null;
    if (file.size > MAX_FILE_BYTES) {
      throw new FileTooLarge(
        `Файл «${file.name}» — ${formatFileSize(file.size)}, а можно до ${formatFileSize(MAX_FILE_BYTES)}.`,
      );
    }
    if (stopped) return;
    options.onPrepared?.({ file, thumb });
    const contentType = file.type || "application/octet-stream";

    // Миниатюра — одним запросом, параллельно с файлом. Не ушла (сеть) —
    // ещё раз, когда файл принят; не ушла и тогда — без неё.
    let thumbName = "";
    let thumbSent: Promise<boolean> = Promise.resolve(false);
    const sendThumb = async (): Promise<boolean> => {
      if (!thumb || !thumbName) return false;
      try {
        const blob = new File([thumb], "thumb", { type: thumb.type });
        await uploadWhole(bucket, thumbName, blob, () => {});
        return true;
      } catch (e) {
        // Уже лежит (докачка того же файла) — годится.
        return /exist|duplicate/i.test((e as Error).message);
      }
    };
    const startThumb = () => {
      if (!thumb) return;
      thumbName = thumbPath(path, thumb.type);
      thumbSent = sendThumb();
    };
    const done = async () => {
      const ok = (await thumbSent) || (await sendThumb());
      finish({
        status: "done",
        attachment: {
          path,
          name: file.name || "файл",
          mime: contentType,
          size: file.size,
          ...(prepared.width && prepared.height
            ? { width: prepared.width, height: prepared.height }
            : {}),
          ...(ok ? { thumb: thumbName } : {}),
        },
      });
    };

    if (!tus.isSupported) {
      path = `${folder}/${crypto.randomUUID()}.${extOf(file.name)}`;
      startThumb();
      await uploadWhole(bucket, path, file, (share) => report({ status: "uploading", share }));
      return done();
    }

    path = `${folder}/${crypto.randomUUID()}.${extOf(file.name)}`;
    let fallback = false;
    let lastShare = 0;
    let retryTimer = 0;
    const upload = new tus.Upload(file, {
      endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
      chunkSize: TUS_CHUNK,
      retryDelays: RETRY_DELAYS,
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      headers: { apikey: SUPABASE_ANON_KEY, "x-upsert": "false" },
      metadata: {
        bucketName: bucket,
        objectName: path,
        contentType,
        cacheControl: "3600",
      },
      // Токен входа живёт час — большой файл качается дольше: свежий на каждый кусок.
      onBeforeRequest: async (req) => {
        req.setHeader("authorization", `Bearer ${await accessToken()}`);
      },
      onProgress: (sent, total) => {
        lastShare = total > 0 ? sent / total : 0;
        report({ status: "uploading", share: lastShare });
      },
      // Повторы самой библиотеки (обрыв, 5xx): показываем «нет связи», пока не пошло.
      onShouldRetry: (e, attempt) => {
        const status = e.originalResponse?.getStatus() ?? 0;
        // Первый же запрос не проходит при живой сети (прокси не пускает TUS) —
        // после двух попыток грузим одним запросом (onError ниже).
        if (!upload.url && status === 0 && attempt >= 1 && navigator.onLine) return false;
        const retry =
          (status < 400 || status >= 500 || status === 409 || status === 423) && navigator.onLine;
        if (retry) report({ status: "waiting", share: lastShare });
        return retry;
      },
      onSuccess: () => void done(),
      onError: (e) => {
        const status =
          "originalResponse" in e && e.originalResponse ? e.originalResponse.getStatus() : 0;
        // На сервере нет TUS — одним запросом, как раньше.
        const noTus =
          status === 404 || status === 405 || status === 501 || (status === 0 && navigator.onLine);
        if (!upload.url && noTus) {
          fallback = true;
          uploadWhole(bucket, path, file, (share) => report({ status: "uploading", share })).then(
            done,
            (err: Error) => finish({ status: "error", message: err.message }),
          );
          return;
        }
        if (status === 0 || status >= 500) {
          // Сеть или сервер: ждём связь и продолжаем с принятого места.
          report({ status: "waiting", share: lastShare });
          if (navigator.onLine) retryTimer = window.setTimeout(() => resumeNow?.(), 15_000);
          return;
        }
        finish({ status: "error", message: tusErrorText(status, e.message) });
      },
    });

    // Тот же файл в эту папку уже начинали — продолжаем ту загрузку.
    const previous = (await upload.findPreviousUploads()).find(
      (p) =>
        p.metadata?.bucketName === bucket &&
        p.metadata?.objectName?.startsWith(`${folder}/`) &&
        !active.has(p.metadata.objectName),
    );
    if (previous) {
      path = previous.metadata.objectName;
      upload.options.metadata = { ...upload.options.metadata, objectName: path };
      upload.resumeFromPreviousUpload(previous);
    }
    active.add(path);
    if (stopped) return;
    startThumb();

    const onOnline = () => resumeNow?.();
    window.addEventListener("online", onOnline);
    resumeNow = () => {
      if (stopped || fallback) return;
      window.clearTimeout(retryTimer);
      report({ status: "uploading", share: lastShare });
      // abort — снять отложенный повтор библиотеки, иначе два запроса разом.
      void upload.abort().then(() => {
        if (!stopped) upload.start();
      });
    };
    abortNow = (forget) => {
      window.clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      void upload.abort(forget).catch(() => {});
    };
    upload.start();
  })().catch((e: Error) => finish({ status: "error", message: e.message }));

  return {
    resume: () => resumeNow?.(),
    cancel: (forget = true) => {
      stopped = true;
      active.delete(path);
      abortNow?.(forget);
    },
  };
}

function tusErrorText(status: number, fallback: string): string {
  if (status === 413) return "файл больше, чем разрешено";
  if (status === 403) return "нет доступа";
  if (status === 409) return "такой файл уже загружен";
  const body = /response text: (.+?), request id/.exec(fallback)?.[1];
  if (body) {
    try {
      const parsed = JSON.parse(body) as { message?: string; error?: string };
      if (parsed.message || parsed.error) return (parsed.message || parsed.error)!;
    } catch {
      /* не JSON — ниже общий текст */
    }
  }
  return status ? `ошибка ${status}` : "нет связи с сервером";
}

/** Одним запросом (сервер без TUS): XMLHttpRequest — у supabase-js нет прогресса. */
async function uploadWhole(
  bucket: string,
  path: string,
  file: File,
  onProgress: (share: number) => void,
) {
  const token = await accessToken();
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${SUPABASE_URL}/storage/v1/object/${bucket}/${path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("apikey", SUPABASE_ANON_KEY);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("Cache-Control", "max-age=3600");
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      if (xhr.status === 413) return reject(new Error("файл больше, чем разрешено"));
      try {
        const body = JSON.parse(xhr.responseText) as { message?: string; error?: string };
        reject(new Error(body.message || body.error || `ошибка ${xhr.status}`));
      } catch {
        reject(new Error(`ошибка ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error("нет связи с сервером"));
    xhr.send(file);
  });
}

// ---- Подписанные ссылки -------------------------------------------------------

/** Ссылку берём повторно, пока ей жить дольше этого: иначе подписываем новую. */
const REUSE_MS = 10 * 60_000;
/** Сколько ждать соседей перед общим запросом подписи. */
const BATCH_DELAY_MS = 8;
/** Storage подписывает пачкой; больше — несколькими запросами. */
const BATCH_MAX = 100;
const PERSIST_KEY = "portal_signed_urls";
const PERSIST_MAX = 600;

type SignedEntry = { url: string; expires: number };
type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type UrlSignerOptions = {
  /** Подписать пачку путей одного бакета: ссылка или null (файла нет) на каждый путь. */
  signMany: (bucket: string, paths: string[]) => Promise<(string | null)[]>;
  /** Подписать одну ссылку «скачать под именем». */
  signDownload: (bucket: string, path: string, download: string) => Promise<string>;
  /** Где ссылки переживают перезагрузку страницы (null — только в памяти). */
  storage: KeyValueStore | null;
  now?: () => number;
  ttlMs?: number;
  delayMs?: number;
};

/**
 * Подписанные ссылки без лишних запросов: показ N вложений — один запрос
 * подписи на бакет (вызовы одного мгновения собираются в пачку, одинаковые —
 * один раз), а готовые ссылки хранятся на устройстве до конца срока: после
 * перезагрузки страницы адрес картинки тот же, и браузер берёт её из своего
 * кэша, а не качает заново. Ссылки «скачать» не хранятся.
 */
export function createUrlSigner(opts: UrlSignerOptions) {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? SIGNED_TTL_S * 1000;
  const delay = opts.delayMs ?? BATCH_DELAY_MS;
  const memory = new Map<string, SignedEntry>();
  // Ссылки «скачать» — отдельно: на устройстве не хранятся.
  const downloads = new Map<string, SignedEntry>();
  const inFlight = new Map<string, Promise<string>>();
  type Waiter = { resolve: (url: string) => void; reject: (e: Error) => void };
  const queue = new Map<string, Map<string, Waiter>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let owner: string | null = null;
  let loaded = false;

  const keyOf = (bucket: string, path: string) => `${bucket}|${path}`;
  const alive = (e: SignedEntry | undefined): e is SignedEntry =>
    !!e && e.expires > now() + REUSE_MS;

  // Хранилище может быть закрыто (режим инкогнито, переполнено) — тогда
  // работаем только с памятью.
  function load() {
    if (loaded) return;
    loaded = true;
    if (!opts.storage) return;
    try {
      const raw = opts.storage.getItem(PERSIST_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { owner?: unknown; items?: unknown };
      if (!saved || typeof saved !== "object" || !saved.items || typeof saved.items !== "object")
        return;
      // Чьи ссылки — неизвестно: не берём.
      if (typeof saved.owner !== "string") return;
      owner = saved.owner;
      for (const [key, value] of Object.entries(saved.items as Record<string, unknown>)) {
        if (!Array.isArray(value)) continue;
        const [url, expires] = value as unknown[];
        if (typeof url !== "string" || typeof expires !== "number") continue;
        const entry = { url, expires };
        if (alive(entry) && !memory.has(key)) memory.set(key, entry);
      }
    } catch {
      // Испорченная запись — начнём с пустой.
    }
  }

  function persist() {
    if (!opts.storage) return;
    try {
      // Только живые ссылки; лишнее — самые близкие к концу срока.
      for (const [key, e] of memory) if (!alive(e)) memory.delete(key);
      const items = [...memory.entries()]
        .sort((a, b) => b[1].expires - a[1].expires)
        .slice(0, PERSIST_MAX);
      if (items.length === 0) opts.storage.removeItem(PERSIST_KEY);
      else
        opts.storage.setItem(
          PERSIST_KEY,
          JSON.stringify({
            owner,
            items: Object.fromEntries(items.map(([key, e]) => [key, [e.url, e.expires]])),
          }),
        );
    } catch {
      // Нет места или доступа — ссылки останутся в памяти.
    }
  }

  async function flush() {
    timer = null;
    const batches = [...queue.entries()];
    queue.clear();
    await Promise.all(
      batches.flatMap(([bucket, waiters]) => {
        const paths = [...waiters.keys()];
        const chunks: string[][] = [];
        for (let i = 0; i < paths.length; i += BATCH_MAX)
          chunks.push(paths.slice(i, i + BATCH_MAX));
        return chunks.map(async (chunk) => {
          try {
            const urls = await opts.signMany(bucket, chunk);
            const expires = now() + ttl;
            chunk.forEach((path, i) => {
              const url = urls[i];
              if (url) {
                memory.set(keyOf(bucket, path), { url, expires });
                waiters.get(path)?.resolve(url);
              } else waiters.get(path)?.reject(new Error("Файл недоступен"));
            });
          } catch (e) {
            const error = e instanceof Error ? e : new Error("Файл недоступен");
            for (const path of chunk) waiters.get(path)?.reject(error);
          }
        });
      }),
    );
    persist();
  }

  function sign(bucket: string, path: string, download?: string): Promise<string> {
    load();
    if (download) {
      const key = `${bucket}|${path}|${download}`;
      const hit = downloads.get(key);
      if (hit && hit.expires > now() + 60_000) return Promise.resolve(hit.url);
      return opts.signDownload(bucket, path, download).then((url) => {
        downloads.set(key, { url, expires: now() + ttl });
        return url;
      });
    }
    const key = keyOf(bucket, path);
    const hit = memory.get(key);
    if (alive(hit)) return Promise.resolve(hit.url);
    const pending = inFlight.get(key);
    if (pending) return pending;
    const promise = new Promise<string>((resolve, reject) => {
      let waiters = queue.get(bucket);
      if (!waiters) queue.set(bucket, (waiters = new Map()));
      waiters.set(path, { resolve, reject });
      if (!timer) timer = setTimeout(() => void flush(), delay);
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  }

  return {
    sign,
    /** До какого момента годится выданная ссылка показа (0 — её нет). */
    expiresAt(bucket: string, path: string): number {
      return memory.get(keyOf(bucket, path))?.expires ?? 0;
    },
    /**
     * Чьи это ссылки. Сменился человек (или вышел — null) — всё стирается:
     * чужие ссылки на устройстве не остаются.
     */
    setOwner(next: string | null) {
      load();
      if (owner === next) return;
      // Подписанное до того, как узнали человека (owner ещё не было), — его же.
      if (owner !== null || next === null) {
        memory.clear();
        downloads.clear();
      }
      owner = next;
      persist();
    },
  };
}

function deviceStorage(): KeyValueStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const signer = createUrlSigner({
  storage: deviceStorage(),
  signMany: async (bucket, paths) => {
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrls(paths, SIGNED_TTL_S);
    if (error || !data) throw new Error(error?.message ?? "Файл недоступен");
    // Ответ — в порядке запроса; сверяем путь на случай, если порядок изменят.
    const byPath = new Map(data.map((d) => [d.path, d]));
    return paths.map((path, i) => {
      const item = data[i]?.path === path ? data[i] : byPath.get(path);
      return item && !item.error && item.signedUrl ? item.signedUrl : null;
    });
  },
  signDownload: async (bucket, path, download) => {
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrl(path, SIGNED_TTL_S, { download });
    if (error || !data) throw new Error(error?.message ?? "Файл недоступен");
    return data.signedUrl;
  },
});

if (typeof window !== "undefined") {
  // Выход или другой человек в этом браузере — сохранённые ссылки стираются.
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") signer.setOwner(null);
    else if (session?.user) signer.setOwner(session.user.id);
  });
}

export function signedFileUrl(bucket: string, path: string, download?: string): Promise<string> {
  return signer.sign(bucket, path, download);
}

export function useSignedFileUrl(bucket: string, path: string | null | undefined) {
  return useQuery({
    queryKey: ["signed_file_url", bucket, path],
    queryFn: () => signedFileUrl(bucket, path!),
    enabled: !!path,
    // Ссылка могла быть взята с устройства и жить меньше часа: устаревает за
    // 10 минут до конца своего срока, а не через 50 минут после запроса.
    staleTime: (query) =>
      path ? Math.max(0, signer.expiresAt(bucket, path) - REUSE_MS - query.state.dataUpdatedAt) : 0,
    gcTime: 55 * 60_000,
  });
}

/**
 * Ссылка для плитки картинки: миниатюра, а если её нет (старый файл) или она
 * недоступна — сам файл. Полный файл при живой миниатюре не запрашивается.
 */
export function useTileUrl(
  bucket: string,
  file: { path: string; thumb?: string | null } | null | undefined,
): string | undefined {
  const thumb = useSignedFileUrl(bucket, file?.thumb);
  const useFile = !!file && (!file.thumb || thumb.isError);
  const full = useSignedFileUrl(bucket, useFile ? file.path : null);
  return useFile ? full.data : thumb.data;
}

/** Скачать под исходным именем. */
export async function downloadStorageFile(bucket: string, f: { path: string; name: string }) {
  const url = await signedFileUrl(bucket, f.path, f.name);
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}
