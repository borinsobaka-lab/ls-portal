import type { ReactNode } from "react";

import { safeHref, URL_RE } from "@/lib/chats/content";
import { cn } from "@/lib/utils";

/** Текст со ссылками (https://…) — без HTML. */
export function Linkified({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    const href = safeHref(m[0]);
    parts.push(
      href ? (
        <a
          key={start}
          href={href}
          target="_blank"
          rel="noreferrer"
          className={cn("break-all text-brand-on-light underline underline-offset-2")}
        >
          {m[0]}
        </a>
      ) : (
        m[0]
      ),
    );
    last = start + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
