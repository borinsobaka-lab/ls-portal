/**
 * Подсказка «кого упомянуть» после «@» в редакторах TipTap: поле сообщения
 * чата (`components/chats/composer.tsx`) и комментарий задачи
 * (`components/description-editor.tsx`). Отдаёт настройку для расширения
 * Mention (`suggestion`), признак «список открыт» (`isOpen` — Enter тогда
 * выбирает человека) и состояние списка для `MentionList`.
 */
import { useCallback, useRef, useState } from "react";

export type MentionCandidate = { id: string; name: string; avatar: string | null; hint?: string };

export type SuggestState = {
  items: MentionCandidate[];
  index: number;
  rect: DOMRect | null;
  command: (item: { id: string; label: string }) => void;
} | null;

type SuggestProps = {
  items: MentionCandidate[];
  clientRect?: (() => DOMRect | null) | null;
  command: (i: { id: string; label: string }) => void;
};

const fold = (s: string) => s.toLowerCase().replace(/ё/g, "е");

/** До 8 человек, у кого имя или фамилия начинается с набранного (или содержит его). */
export function matchCandidates(candidates: MentionCandidate[], query: string): MentionCandidate[] {
  const q = fold(query);
  return candidates
    .filter(
      (c) =>
        q === "" ||
        fold(c.name)
          .split(/\s+/)
          .some((w) => w.startsWith(q)) ||
        fold(c.name).includes(q),
    )
    .slice(0, 8);
}

export function useMentionSuggest(candidates: MentionCandidate[]) {
  const [suggest, setSuggest] = useState<SuggestState>(null);
  const suggestRef = useRef<SuggestState>(null);
  suggestRef.current = suggest;
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;

  const suggestion = useCallback(
    (char: string) => ({
      char,
      allowSpaces: false,
      items: ({ query }: { query: string }) => matchCandidates(candidatesRef.current, query),
      render: () => ({
        onStart: (p: SuggestProps) =>
          setSuggest({
            items: p.items,
            index: 0,
            rect: p.clientRect?.() ?? null,
            command: p.command,
          }),
        onUpdate: (p: SuggestProps) =>
          setSuggest((s) => ({
            items: p.items,
            index: Math.min(s?.index ?? 0, Math.max(p.items.length - 1, 0)),
            rect: p.clientRect?.() ?? null,
            command: p.command,
          })),
        onKeyDown: ({ event }: { event: KeyboardEvent }) => {
          const s = suggestRef.current;
          if (!s || s.items.length === 0) return false;
          if (event.key === "ArrowDown") {
            setSuggest({ ...s, index: (s.index + 1) % s.items.length });
            return true;
          }
          if (event.key === "ArrowUp") {
            setSuggest({ ...s, index: (s.index - 1 + s.items.length) % s.items.length });
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const item = s.items[s.index];
            s.command({ id: item.id, label: item.name });
            return true;
          }
          if (event.key === "Escape") {
            setSuggest(null);
            return true;
          }
          return false;
        },
        onExit: () => setSuggest(null),
      }),
    }),
    [],
  );
  const isOpen = useCallback(() => (suggestRef.current?.items.length ?? 0) > 0, []);
  return { suggest, suggestion, isOpen };
}
