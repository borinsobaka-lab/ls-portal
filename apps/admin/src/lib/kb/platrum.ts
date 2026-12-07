/**
 * Картинки из Platrum в документах базы знаний (решение владельца
 * 2026-12-07). При переносе статей картинки Platrum остались текстом:
 * `![](https://ladystretchstudio.platrum.ru/file/get?id=<id>#0 =13x13)`.
 * Редактор такой текст не понимает, а файлы лежат в Platrum.
 *
 * - маленькие (13×13 — квадратики-чекбоксы опросных листов) → «☐»;
 * - есть файл в архиве (имя файла — id Platrum) → блок «Картинка»;
 * - иначе ссылка остаётся и попадает в «не перенесено».
 *
 * Хвосты бывают с ошибками («#1 =13x130») — картинку узнаём по id, размер —
 * по первому числу. Без React и без сети: инструмент —
 * components/kb/platrum-images-card.tsx.
 */

/** `![подпись](…platrum.ru/file/get?id=<id>…)`; хвост — до закрывающей скобки. */
const REF_RE =
  /!\[[^\]]*\]\(\s*https?:\/\/[a-z0-9.-]*platrum\.ru\/file\/get\?id=([0-9a-z]+)[^)]*\)/gi;
/** Квадратик — ширина или высота в разметке не больше этого. */
const CHECKBOX_MAX = 32;
export const PLATRUM_CHECKBOX = "☐";

export type PlatrumRef = { id: string; checkbox: boolean };

/** Ссылки Platrum в тексте. */
export function platrumRefs(text: string): PlatrumRef[] {
  return [...text.matchAll(REF_RE)].map((m) => ({
    id: m[1].toLowerCase(),
    checkbox: isCheckbox(m[0]),
  }));
}

function isCheckbox(markup: string): boolean {
  const size = /=\s*(\d+)\s*x\s*(\d+)/i.exec(markup);
  if (!size) return false;
  return Number(size[1]) <= CHECKBOX_MAX || Number(size[2]) <= CHECKBOX_MAX;
}

type Json = Record<string, unknown>;
/** Строчное содержимое BlockNote (ячейка таблицы — нет: её пустую не терять). */
const INLINE_TYPES = new Set(["text", "link", "mention"]);
type Block = Json & { type?: string; content?: unknown; children?: Block[] };

export type PlatrumImageBlock = {
  id: string;
  type: "image";
  props: Json;
  children: [];
};

export type PlatrumResult = {
  doc: unknown[];
  /** Заменено на «☐». */
  checkboxes: number;
  /** Вставлено картинками. */
  images: number;
  /** id без файла в архиве (не квадратики) — остались как были. */
  missing: string[];
};

export type PlatrumOptions = {
  /** Ссылка `kbfile:…` загруженной картинки этого id; нет — не перенесено. */
  imageUrl: (id: string) => string | undefined;
  newId?: () => string;
};

function imageBlock(url: string, newId: () => string): PlatrumImageBlock {
  return {
    id: newId(),
    type: "image",
    props: {
      backgroundColor: "default",
      textAlignment: "left",
      name: "",
      url,
      caption: "",
      showPreview: true,
    },
    children: [],
  };
}

const isTextItem = (v: unknown): v is Json & { type: "text"; text: string } =>
  !!v &&
  typeof v === "object" &&
  (v as Json).type === "text" &&
  typeof (v as Json).text === "string";

/**
 * Переписать документ. Ссылка-картинка уходит из текста блока, а сама
 * картинка встаёт отдельным блоком: в абзаце — на своё место (абзац делится),
 * в прочих блоках (пункт списка, заголовок, таблица) — сразу после блока.
 */
export function replacePlatrumRefs(doc: unknown, opts: PlatrumOptions): PlatrumResult {
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const missing = new Set<string>();
  let checkboxes = 0;
  let images = 0;

  /**
   * Текст одного куска: «☐» на месте квадратиков, картинки — разрывы.
   * Возвращает части: строки и ссылки на картинки по порядку.
   */
  const splitText = (text: string): (string | { url: string })[] => {
    const parts: (string | { url: string })[] = [];
    let last = 0;
    let buf = "";
    for (const m of text.matchAll(REF_RE)) {
      const at = m.index ?? 0;
      buf += text.slice(last, at);
      last = at + m[0].length;
      const id = m[1].toLowerCase();
      const url = opts.imageUrl(id);
      if (url) {
        images++;
        parts.push(buf);
        buf = "";
        parts.push({ url });
        // Пробелы вокруг картинки в тексте больше не нужны.
        const rest = /^[ \t]+/.exec(text.slice(last));
        if (rest) last += rest[0].length;
      } else if (isCheckbox(m[0])) {
        checkboxes++;
        buf += PLATRUM_CHECKBOX;
        // «…=13x13)  Травмы» — один пробел после квадратика.
        const rest = /^[ \t]*/.exec(text.slice(last));
        last += rest ? rest[0].length : 0;
        if (text.length > last) buf += " ";
      } else {
        missing.add(id);
        buf += m[0];
      }
    }
    parts.push(buf + text.slice(last));
    return parts;
  };

  /** Строчное содержимое → куски между картинками и сами картинки. */
  const splitInline = (items: unknown[]): { segments: unknown[][]; urls: string[] } => {
    const segments: unknown[][] = [[]];
    const urls: string[] = [];
    for (const item of items) {
      if (isTextItem(item)) {
        const parts = splitText(item.text);
        parts.forEach((p) => {
          if (typeof p === "string") {
            if (p) segments[segments.length - 1].push({ ...item, text: p });
          } else {
            urls.push(p.url);
            segments.push([]);
          }
        });
      } else if (item && typeof item === "object" && Array.isArray((item as Json).content)) {
        // Ссылка: её текст — те же правила, картинки — после блока.
        const inner = splitInline((item as Json).content as unknown[]);
        urls.push(...inner.urls);
        const content = inner.segments.flat();
        if (content.length) segments[segments.length - 1].push({ ...(item as Json), content });
      } else {
        segments[segments.length - 1].push(item);
      }
    }
    return { segments, urls };
  };

  /** Таблица и прочее не строчное: квадратики — на месте, картинки — после блока. */
  const walkContent = (content: unknown, urls: string[]): unknown => {
    if (Array.isArray(content)) {
      if (
        content.length &&
        content.every((x) => INLINE_TYPES.has(String((x as Json | null)?.type)))
      ) {
        const r = splitInline(content);
        urls.push(...r.urls);
        return r.segments.flat();
      }
      return content.map((x) => walkContent(x, urls));
    }
    if (content && typeof content === "object") {
      return Object.fromEntries(
        Object.entries(content as Json).map(([k, v]) => [k, walkContent(v, urls)]),
      );
    }
    return content;
  };

  const walkBlocks = (blocks: Block[]): Block[] => {
    const out: Block[] = [];
    for (const b of blocks) {
      const children = Array.isArray(b.children) ? walkBlocks(b.children) : b.children;
      const base: Block = children === b.children ? b : { ...b, children };
      if (Array.isArray(b.content) && (b.type ?? "paragraph") === "paragraph") {
        const { segments, urls } = splitInline(b.content);
        if (!urls.length) {
          out.push({ ...base, content: segments[0] });
          continue;
        }
        // Абзац делится: текст, картинка, текст… Вложенное — к последнему куску текста.
        segments.forEach((seg, i) => {
          const last = i === segments.length - 1;
          const hasText = seg.some((x) => !isTextItem(x) || x.text.trim() !== "");
          if (hasText) {
            out.push({
              ...base,
              id: i === 0 ? b.id : newId(),
              content: seg,
              children: last ? children : [],
            });
          } else if (last && Array.isArray(children) && children.length) {
            out.push(...children);
          }
          if (!last) out.push(imageBlock(urls[i], newId));
        });
        continue;
      }
      if (b.content !== undefined && typeof b.content === "object") {
        const urls: string[] = [];
        const content = walkContent(b.content, urls);
        out.push({ ...base, content });
        urls.forEach((u) => out.push(imageBlock(u, newId)));
        continue;
      }
      out.push(base);
    }
    return out;
  };

  const result = walkBlocks((Array.isArray(doc) ? doc : []) as Block[]);
  return { doc: result, checkboxes, images, missing: [...missing] };
}

/** id картинок Platrum в документе (любое место), без повторов. */
export function documentPlatrumIds(doc: unknown): PlatrumRef[] {
  const seen = new Map<string, PlatrumRef>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      for (const r of platrumRefs(v)) if (!seen.has(r.id)) seen.set(r.id, r);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(doc);
  return [...seen.values()];
}

/** Остались ли в документе упоминания Platrum (после замены — что не вышло). */
export function documentMentionsPlatrum(doc: unknown): boolean {
  return JSON.stringify(doc ?? null).includes("platrum.ru");
}

/** id Platrum из имени файла архива: `<id>.png`. */
export function platrumIdFromFileName(name: string): string | null {
  const base = name.split("/").pop() ?? "";
  const m = /^([0-9a-z]+)\.(png|jpe?g|gif|webp|bmp)$/i.exec(base);
  return m ? m[1].toLowerCase() : null;
}
