import { supabase } from "@/integrations/supabase/client";

/**
 * Подписанные ссылки на файлы закрытых бакетов — с запоминанием в
 * localStorage. Ссылка с новой подписью — новый адрес, и браузер качал
 * картинку заново при каждом открытии страницы (кэш браузера — по адресу).
 * Пока запомненная ссылка жива, тот же адрес берётся из кэша браузера.
 *
 * Хранится до 6 часов; берётся, если жить ей ещё больше часа (страница
 * может провисеть открытой — устаревшая ссылка давала бы ошибку). При
 * выходе из админки всё запомненное стирается.
 */
const STORE_KEY = "signed-urls-v1";
const TTL_S = 6 * 60 * 60;
const MIN_LEFT_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 500;

type Entry = { url: string; expires: number };

let memory: Map<string, Entry> | null = null;

function load(): Map<string, Entry> {
  if (memory) return memory;
  memory = new Map();
  if (typeof window === "undefined") return memory;
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    const now = Date.now();
    for (const [k, v] of Object.entries(raw ? (JSON.parse(raw) as Record<string, Entry>) : {})) {
      if (v && typeof v.url === "string" && v.expires - now > MIN_LEFT_MS) memory.set(k, v);
    }
  } catch {
    // Повреждённая запись — начнём с пустого.
  }
  return memory;
}

function save() {
  if (typeof window === "undefined" || !memory) return;
  // Самые старые — вон, чтобы не расти бесконечно.
  while (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value as string);
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(memory)));
  } catch {
    // Нет места или запрещено — останется кэш в памяти.
  }
}

export function clearSignedUrlCache() {
  memory = new Map();
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORE_KEY);
  } catch {
    // ignore
  }
}

if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") clearSignedUrlCache();
  });
}

/** Подписанная ссылка на файл `path` бакета `bucket` (из кэша, если жива). */
export async function cachedSignedUrl(bucket: string, path: string): Promise<string> {
  const cache = load();
  const key = `${bucket}/${path}`;
  const hit = cache.get(key);
  if (hit && hit.expires - Date.now() > MIN_LEFT_MS) return hit.url;
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, TTL_S);
  if (error || !data) throw new Error(error?.message ?? "Файл недоступен");
  cache.delete(key);
  cache.set(key, { url: data.signedUrl, expires: Date.now() + TTL_S * 1000 });
  save();
  return data.signedUrl;
}
