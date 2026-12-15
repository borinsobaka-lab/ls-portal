import { useEffect, useState } from "react";

import { cachedKbFileUrl, resolveKbFileUrl } from "@/lib/kb/files";

/**
 * Адрес файла статьи для показа (лёгкий показ, components/kb/kb-reader.tsx):
 * `kbfile:<путь>` — подписанная ссылка. Ссылка из кэша (её заранее
 * запрашивает `presignKbDocument`) известна с первой отрисовки, иначе —
 * null, пока не придёт. Не вышло — null: блок остаётся пустым, как в редакторе.
 */
export function useKbFileUrl(url: string): string | null {
  const [state, setState] = useState(() => ({ url, src: cachedKbFileUrl(url) }));
  const src = state.url === url ? state.src : cachedKbFileUrl(url);
  useEffect(() => {
    if (!url || src) return;
    let alive = true;
    resolveKbFileUrl(url)
      .then((resolved) => alive && setState({ url, src: resolved }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [url, src]);
  return src;
}
