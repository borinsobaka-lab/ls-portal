/**
 * Описание задачи (решения владельца 2026-12-17): везде — в окне постановки,
 * в регулярной задаче и в карточке задачи — тот же редактор с
 * форматированием, что у события календаря (TipTap,
 * `components/description-editor.tsx`), а хранится описание задачи, как и
 * раньше, документом BlockNote (его рисует карточка, его ищет база).
 *
 * Здесь — перевод между документом TipTap (ProseMirror JSON) и блоками
 * BlockNote: абзац, заголовок, списки, чек-лист, цитата; жирный, курсив,
 * зачёркнутый, код, ссылка, перенос строки. Без потерь: id и свойства
 * блоков (цвет, выравнивание) — в скрытых атрибутах узлов (`bnId`,
 * `bnProps`), прочие стили текста (цвет, подчёркивание) — меткой `bnStyle`,
 * блоки и строчные элементы, которых в редакторе нет (картинка, файл,
 * таблица, колонки, упоминание), — как есть, плашкой (`bnBlock`, `bnInline`;
 * узлы редактора — `components/description-embeds.ts`).
 */

export type PmMark = { type: string; attrs?: Record<string, unknown> };
export type PmNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: PmNode[];
  marks?: PmMark[];
  text?: string;
};

type Styles = Record<string, unknown>;
type BnText = { type: "text"; text: string; styles: Styles };
type BnLink = { type: "link"; href: string; content: BnText[] };
type BnInline = BnText | BnLink | Record<string, unknown>;
export type BnBlock = {
  id: string;
  type: string;
  props: Record<string, unknown>;
  content?: BnInline[];
  children: BnBlock[];
  [key: string]: unknown;
};

/** Стили BlockNote, у которых в редакторе своя метка. */
const STYLE_MARK: Record<string, string> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  code: "code",
};
const MARK_STYLE: Record<string, string> = Object.fromEntries(
  Object.entries(STYLE_MARK).map(([s, m]) => [m, s]),
);

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/* ---------- TipTap → BlockNote ---------- */

function inlineToBn(nodes: PmNode[] | undefined): BnInline[] {
  const out: BnInline[] = [];
  const push = (text: string, styles: Styles, href: string | null) => {
    if (!text) return;
    const t: BnText = { type: "text", text, styles };
    const last = out[out.length - 1] as BnInline | undefined;
    if (href) {
      if (last && last.type === "link" && (last as BnLink).href === href)
        (last as BnLink).content.push(t);
      else out.push({ type: "link", href, content: [t] });
    } else out.push(t);
  };
  for (const n of nodes ?? []) {
    if (n.type === "hardBreak") {
      push("\n", {}, null);
      continue;
    }
    if (n.type === "bnInline") {
      if (isRecord(n.attrs?.inline)) out.push(n.attrs.inline);
      continue;
    }
    if (n.type !== "text" || !n.text) continue;
    const styles: Styles = {};
    let href: string | null = null;
    for (const m of n.marks ?? []) {
      const s = MARK_STYLE[m.type];
      if (s) styles[s] = true;
      if (m.type === "bnStyle" && isRecord(m.attrs?.styles)) Object.assign(styles, m.attrs.styles);
      if (m.type === "link" && typeof m.attrs?.href === "string") href = m.attrs.href;
    }
    push(n.text, styles, href);
  }
  return out;
}

/** Собирает блоки, следя, чтобы id не повторялись (копия абзаца, вставка). */
function makeBlocks() {
  const used = new Set<string>();
  const idOf = (n: PmNode | undefined) => {
    const id = n?.attrs?.bnId;
    if (typeof id === "string" && id && !used.has(id)) {
      used.add(id);
      return id;
    }
    const fresh = newId();
    used.add(fresh);
    return fresh;
  };
  const block = (
    n: PmNode | undefined,
    type: string,
    content: BnInline[],
    props: Record<string, unknown> = {},
    children: BnBlock[] = [],
  ): BnBlock => {
    const saved = isRecord(n?.attrs?.bnProps) ? n.attrs.bnProps : {};
    return { id: idOf(n), type, props: { ...saved, ...props }, content, children };
  };

  /** Пункт списка: первый абзац — текст пункта, остальное — вложенное. */
  const listItem = (item: PmNode, type: string, props: Record<string, unknown>): BnBlock => {
    const [first, ...rest] = item.content ?? [];
    const head = first && first.type === "paragraph" ? first : null;
    const children = convert(head ? rest : (item.content ?? []));
    return block(item, type, head ? inlineToBn(head.content) : [], props, children);
  };

  const convert = (nodes: PmNode[]): BnBlock[] => {
    const out: BnBlock[] = [];
    for (const n of nodes) {
      switch (n.type) {
        case "paragraph":
          out.push(block(n, "paragraph", inlineToBn(n.content)));
          break;
        case "heading": {
          const level = Math.min(3, Math.max(1, Number(n.attrs?.level) || 2));
          out.push(block(n, "heading", inlineToBn(n.content), { level }));
          break;
        }
        case "bulletList":
          for (const it of n.content ?? []) out.push(listItem(it, "bulletListItem", {}));
          break;
        case "orderedList":
          for (const it of n.content ?? []) out.push(listItem(it, "numberedListItem", {}));
          break;
        case "taskList":
          for (const it of n.content ?? [])
            out.push(listItem(it, "checkListItem", { checked: !!it.attrs?.checked }));
          break;
        case "blockquote":
          for (const b of convert(n.content ?? []))
            out.push(b.type === "paragraph" ? { ...b, type: "quote" } : b);
          break;
        case "bnBlock": {
          const raw = n.attrs?.block;
          if (isRecord(raw) && typeof raw.type === "string") {
            const id = typeof raw.id === "string" && !used.has(raw.id) ? raw.id : newId();
            used.add(id);
            out.push({
              ...raw,
              id,
              type: raw.type,
              props: isRecord(raw.props) ? raw.props : {},
              children: Array.isArray(raw.children) ? (raw.children as BnBlock[]) : [],
            });
          }
          break;
        }
        default:
          // Незнакомый узел — его текст абзацем, чтобы ничего не пропало.
          if (n.content?.length) out.push(...convert(n.content));
      }
    }
    return out;
  };
  return convert;
}

const isBlank = (b: BnBlock) =>
  b.type === "paragraph" &&
  !b.children.length &&
  (b.content ?? []).every((c) => c.type === "text" && !String(c.text ?? "").trim());

/** Документ TipTap → блоки BlockNote; пустой документ — null. */
export function pmToBlocks(doc: PmNode | null | undefined): BnBlock[] | null {
  if (!doc) return null;
  const blocks = makeBlocks()(doc.content ?? []);
  while (blocks.length && isBlank(blocks[blocks.length - 1])) blocks.pop();
  while (blocks.length && isBlank(blocks[0])) blocks.shift();
  return blocks.length ? blocks : null;
}

/* ---------- BlockNote → TipTap ---------- */

function textToPm(text: string, marks: PmMark[]): PmNode[] {
  const out: PmNode[] = [];
  text.split("\n").forEach((part, i) => {
    if (i > 0) out.push({ type: "hardBreak" });
    if (part)
      out.push(marks.length ? { type: "text", text: part, marks } : { type: "text", text: part });
  });
  return out;
}

function stylesToMarks(styles: unknown): PmMark[] {
  if (!isRecord(styles)) return [];
  const marks: PmMark[] = [];
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(styles)) {
    if (STYLE_MARK[k]) {
      if (v === true) marks.push({ type: STYLE_MARK[k] });
    } else if (v !== undefined && v !== false && v !== null) extra[k] = v;
  }
  if (Object.keys(extra).length) marks.push({ type: "bnStyle", attrs: { styles: extra } });
  return marks;
}

function inlineToPm(content: unknown): PmNode[] {
  if (typeof content === "string") return textToPm(content, []);
  if (!Array.isArray(content)) return [];
  const out: PmNode[] = [];
  for (const c of content) {
    if (typeof c === "string") out.push(...textToPm(c, []));
    else if (!isRecord(c)) continue;
    else if (c.type === "text" && typeof c.text === "string")
      out.push(...textToPm(c.text, stylesToMarks(c.styles)));
    else if (c.type === "link" && typeof c.href === "string") {
      const link: PmMark = { type: "link", attrs: { href: c.href } };
      const parts = Array.isArray(c.content) ? c.content : [{ text: String(c.content ?? c.href) }];
      for (const p of parts)
        if (isRecord(p) && typeof p.text === "string")
          out.push(...textToPm(p.text, [...stylesToMarks(p.styles), link]));
    } else out.push({ type: "bnInline", attrs: { inline: c } });
  }
  return out;
}

const LIST_OF: Record<string, string> = {
  bulletListItem: "bulletList",
  numberedListItem: "orderedList",
  checkListItem: "taskList",
};
/** Свойства, которые редактор задаёт сам (уровень, отметка). */
const OWN_PROPS = new Set(["level", "checked"]);

/** Скрытые атрибуты узла: id блока и его свойства (цвет, выравнивание). */
function hidden(raw: Record<string, unknown>): Record<string, unknown> {
  const props = isRecord(raw.props) ? raw.props : {};
  const rest = Object.fromEntries(Object.entries(props).filter(([k]) => !OWN_PROPS.has(k)));
  return {
    bnId: typeof raw.id === "string" ? raw.id : null,
    bnProps: Object.keys(rest).length ? rest : null,
  };
}

/** Блоки BlockNote → документ TipTap (для правки в редакторе описания). */
export function blocksToPm(blocks: unknown[] | null | undefined): PmNode {
  const convert = (list: unknown[]): PmNode[] => {
    const out: PmNode[] = [];
    for (const raw of list) {
      if (!isRecord(raw) || typeof raw.type !== "string") continue;
      const props = isRecord(raw.props) ? raw.props : {};
      const listType = LIST_OF[raw.type];
      const textual =
        listType ||
        ["paragraph", "heading", "quote"].includes(raw.type) ||
        // Простой «спойлер» без вложенного — обычный абзац.
        (raw.type === "toggleListItem" && !(Array.isArray(raw.children) && raw.children.length));
      if (!textual) {
        out.push({ type: "bnBlock", attrs: { block: raw } });
        continue;
      }
      const inline = inlineToPm(raw.content);
      const children = Array.isArray(raw.children) ? convert(raw.children) : [];
      if (listType) {
        const item: PmNode = {
          type: raw.type === "checkListItem" ? "taskItem" : "listItem",
          attrs: {
            ...hidden(raw),
            ...(raw.type === "checkListItem" ? { checked: props.checked === true } : {}),
          },
          content: [{ type: "paragraph", content: inline }, ...children],
        };
        const last = out[out.length - 1];
        if (last?.type === listType) last.content!.push(item);
        else out.push({ type: listType, content: [item] });
        continue;
      }
      if (raw.type === "heading") {
        const level = Number(props.level) >= 3 ? 3 : 2;
        out.push({ type: "heading", attrs: { level, ...hidden(raw) }, content: inline });
      } else if (raw.type === "quote") {
        const last = out[out.length - 1];
        const p: PmNode = { type: "paragraph", attrs: hidden(raw), content: inline };
        if (last?.type === "blockquote") last.content!.push(p);
        else out.push({ type: "blockquote", content: [p] });
      } else {
        out.push({ type: "paragraph", attrs: hidden(raw), content: inline });
      }
      // Вложенное у абзаца (отступ в BlockNote) — следом.
      out.push(...children);
    }
    return out;
  };
  const content = convert(blocks ?? []);
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

/** Что положить в редактор: описание задачи или сообщения (или пусто). */
export function descriptionDraft(blocks: unknown[] | null | undefined): PmNode | null {
  return blocks?.length ? blocksToPm(blocks) : null;
}

/** Подпись плашки блока, которого нет в редакторе (картинка, файл…). */
export function embedLabel(raw: unknown): string {
  if (!isRecord(raw)) return "Блок";
  const props = isRecord(raw.props) ? raw.props : {};
  const name =
    (typeof props.name === "string" && props.name) ||
    (typeof props.caption === "string" && props.caption) ||
    (typeof props.url === "string" && props.url.split("/").pop()) ||
    "";
  const KIND: Record<string, string> = {
    image: "Картинка",
    gallery: "Картинки",
    video: "Видео",
    audio: "Аудио",
    file: "Файл",
    pdf: "PDF",
    embed: "Видео по ссылке",
    table: "Таблица",
    columns: "Колонки",
    divider: "Разделитель",
    toggleListItem: "Спойлер",
    codeBlock: "Код",
  };
  const kind = KIND[String(raw.type)] ?? "Блок";
  return name ? `${kind}: ${name}` : kind;
}

/** Подпись строчного элемента (упоминание и др.). */
export function inlineLabel(raw: unknown): string {
  if (!isRecord(raw)) return "…";
  const props = isRecord(raw.props) ? raw.props : {};
  if (raw.type === "mention") return `@${String(props.name ?? "")}`;
  if (typeof raw.text === "string") return raw.text;
  return "…";
}
