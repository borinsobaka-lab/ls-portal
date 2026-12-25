/**
 * Теги статей базы знаний (решение владельца 2026-10-25) — логика без React.
 * Схема — db/migrations/2026-10-25_zzzzzzzzz_kb_tags.sql: теги свои у
 * каждой базы, имя без регистра уникально, у статьи — до 10 тегов.
 */

import { PALETTE, paletteKey, type PaletteKey } from "@/lib/palette";

export type KbTag = { id: string; name: string; color?: KbTagColor | null };

/**
 * Цвет тега — ключ палитры портала (`lib/palette.ts`; kb_tags.color, null —
 * серый): текст — насыщенный тон, подложка — светлая того же цвета, у
 * насыщенных цветов — плотнее; в тёмной теме базы — светлый текст на
 * приглушённой подложке. Классы — целиком строками, чтобы их нашёл Tailwind.
 */
export type KbTagColor = PaletteKey;

const CHIP: Record<KbTagColor, string> = {
  gray: "bg-slate-100 text-slate-700 dark:bg-slate-400/15 dark:text-slate-300",
  red: "bg-red-100 text-red-700 dark:bg-red-400/15 dark:text-red-300",
  orange: "bg-orange-100 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300",
  yellow: "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300",
  green: "bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  teal: "bg-teal-100 text-teal-700 dark:bg-teal-400/15 dark:text-teal-300",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
  purple: "bg-violet-100 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
  pink: "bg-pink-100 text-pink-700 dark:bg-pink-400/15 dark:text-pink-300",
  sky: "bg-sky-100 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
  lime: "bg-lime-100 text-lime-800 dark:bg-lime-400/15 dark:text-lime-300",
  "green-dark": "bg-emerald-200 text-emerald-900 dark:bg-emerald-400/30 dark:text-emerald-200",
  "yellow-dark": "bg-amber-200 text-amber-900 dark:bg-amber-400/30 dark:text-amber-200",
  "orange-dark": "bg-orange-200 text-orange-900 dark:bg-orange-400/30 dark:text-orange-200",
  "red-dark": "bg-red-200 text-red-900 dark:bg-red-400/30 dark:text-red-200",
  "purple-dark": "bg-violet-200 text-violet-900 dark:bg-violet-400/30 dark:text-violet-200",
  "blue-dark": "bg-blue-200 text-blue-900 dark:bg-blue-400/30 dark:text-blue-200",
  "lime-dark": "bg-lime-200 text-lime-900 dark:bg-lime-400/30 dark:text-lime-200",
  "pink-dark": "bg-pink-200 text-pink-900 dark:bg-pink-400/30 dark:text-pink-200",
  "gray-dark": "bg-slate-200 text-slate-900 dark:bg-slate-400/30 dark:text-slate-200",
};

/** Цвет тега; незнакомый или пустой — серый. */
export function kbTagColor(color: string | null | undefined): {
  key: KbTagColor;
  label: string;
  chip: string;
} {
  const key = paletteKey(color) ?? "gray";
  return { key, label: PALETTE.find((c) => c.key === key)!.label, chip: CHIP[key] };
}

/** Теги статей базы: статья → id её тегов. */
export type KbNodeTags = Map<string, string[]>;

export const KB_TAG_MAX_LENGTH = 40;
export const KB_TAGS_PER_ARTICLE = 10;

/** Как имя сохранит база: без «#» в начале, пробелов по краям и двойных пробелов. */
export function normalizeTagName(raw: string): string {
  return raw
    .replace(/^\s*#+/, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, KB_TAG_MAX_LENGTH);
}

const key = (s: string) => normalizeTagName(s).toLocaleLowerCase("ru");

/** Тег с тем же именем (без регистра) — чтобы не заводить второй «Касса». */
export function findTagByName(tags: KbTag[], name: string): KbTag | undefined {
  const k = key(name);
  return k ? tags.find((t) => key(t.name) === k) : undefined;
}

export function sortTags(tags: KbTag[]): KbTag[] {
  return [...tags].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

/**
 * Теги под строку поиска: имя содержит запрос («#» не мешает). Сначала
 * точное совпадение, затем начинающиеся с запроса, затем остальные по имени.
 */
export function matchTags(tags: KbTag[], query: string): KbTag[] {
  const q = key(query);
  if (!q) return [];
  const rank = (t: KbTag) => {
    const n = key(t.name);
    return n === q ? 0 : n.startsWith(q) ? 1 : 2;
  };
  return tags
    .filter((t) => key(t.name).includes(q))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ru"));
}

/** Строки kb_node_tags → статья → её теги (по имени тега). */
export function groupNodeTags(
  rows: { node_id: string; tag_id: string }[],
  tags: KbTag[],
): KbNodeTags {
  const order = new Map(sortTags(tags).map((t, i) => [t.id, i]));
  const map: KbNodeTags = new Map();
  for (const r of rows) {
    if (!order.has(r.tag_id)) continue;
    const list = map.get(r.node_id) ?? [];
    list.push(r.tag_id);
    map.set(r.node_id, list);
  }
  for (const list of map.values()) list.sort((a, b) => order.get(a)! - order.get(b)!);
  return map;
}

/** Сколько статей с каждым тегом — только из тех, что прошли `counts`. */
export function tagArticleCounts(
  nodeTags: KbNodeTags,
  counts: (nodeId: string) => boolean,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [nodeId, ids] of nodeTags) {
    if (!counts(nodeId)) continue;
    for (const id of ids) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/** Статьи с тегом. */
export function nodesWithTag(nodeTags: KbNodeTags, tagId: string): string[] {
  return [...nodeTags].filter(([, ids]) => ids.includes(tagId)).map(([nodeId]) => nodeId);
}

/** Что поменять в kb_node_tags: какие добавить и какие снять. */
export function tagDiff(prev: string[], next: string[]): { add: string[]; remove: string[] } {
  return {
    add: next.filter((id) => !prev.includes(id)),
    remove: prev.filter((id) => !next.includes(id)),
  };
}
