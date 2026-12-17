/**
 * Описание задачи и шаблона в окне постановки (решение владельца 2026-12-17):
 * тот же редактор с форматированием, что у события календаря (TipTap,
 * `components/description-editor.tsx`), а хранится описание задачи, как и
 * раньше, документом BlockNote (его рисует и правит карточка задачи).
 * Здесь — перевод между документом TipTap (ProseMirror JSON) и блоками
 * BlockNote: абзац, заголовок, списки, чек-лист, цитата; жирный, курсив,
 * зачёркнутый, код, ссылка, перенос строки.
 */

export type PmMark = { type: string; attrs?: Record<string, unknown> };
export type PmNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: PmNode[];
  marks?: PmMark[];
  text?: string;
};

type Styles = Partial<Record<"bold" | "italic" | "strike" | "code", true>>;
type BnText = { type: "text"; text: string; styles: Styles };
type BnLink = { type: "link"; href: string; content: BnText[] };
type BnInline = BnText | BnLink;
export type BnBlock = {
  id: string;
  type: string;
  props: Record<string, unknown>;
  content: BnInline[];
  children: BnBlock[];
};

const MARK_STYLE: Record<string, keyof Styles> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  code: "code",
};
const STYLE_MARK: Record<keyof Styles, string> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  code: "code",
};

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

function block(
  type: string,
  content: BnInline[],
  props: Record<string, unknown> = {},
  children: BnBlock[] = [],
): BnBlock {
  return { id: newId(), type, props, content, children };
}

/* ---------- TipTap → BlockNote ---------- */

function inlineToBn(nodes: PmNode[] | undefined): BnInline[] {
  const out: BnInline[] = [];
  const push = (text: string, styles: Styles, href: string | null) => {
    if (!text) return;
    const t: BnText = { type: "text", text, styles };
    const last = out[out.length - 1];
    if (href) {
      if (last?.type === "link" && last.href === href) last.content.push(t);
      else out.push({ type: "link", href, content: [t] });
    } else out.push(t);
  };
  for (const n of nodes ?? []) {
    if (n.type === "hardBreak") {
      push("\n", {}, null);
      continue;
    }
    if (n.type !== "text" || !n.text) continue;
    const styles: Styles = {};
    let href: string | null = null;
    for (const m of n.marks ?? []) {
      const s = MARK_STYLE[m.type];
      if (s) styles[s] = true;
      if (m.type === "link" && typeof m.attrs?.href === "string") href = m.attrs.href;
    }
    push(n.text, styles, href);
  }
  return out;
}

/** Пункт списка: первый абзац — текст пункта, остальное — вложенное. */
function listItemToBn(item: PmNode, type: string, props: Record<string, unknown>): BnBlock {
  const [first, ...rest] = item.content ?? [];
  const head = first && first.type === "paragraph" ? first : null;
  const children = pmBlocksToBn(head ? rest : (item.content ?? []));
  return block(type, head ? inlineToBn(head.content) : [], props, children);
}

function pmBlocksToBn(nodes: PmNode[]): BnBlock[] {
  const out: BnBlock[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "paragraph":
        out.push(block("paragraph", inlineToBn(n.content)));
        break;
      case "heading": {
        const level = Math.min(3, Math.max(1, Number(n.attrs?.level) || 2));
        out.push(block("heading", inlineToBn(n.content), { level }));
        break;
      }
      case "bulletList":
        for (const it of n.content ?? []) out.push(listItemToBn(it, "bulletListItem", {}));
        break;
      case "orderedList":
        for (const it of n.content ?? []) out.push(listItemToBn(it, "numberedListItem", {}));
        break;
      case "taskList":
        for (const it of n.content ?? [])
          out.push(listItemToBn(it, "checkListItem", { checked: !!it.attrs?.checked }));
        break;
      case "blockquote":
        for (const b of pmBlocksToBn(n.content ?? []))
          out.push(b.type === "paragraph" ? { ...b, type: "quote" } : b);
        break;
      default:
        // Незнакомый блок — его текст абзацем, чтобы ничего не пропало.
        if (n.content?.length) out.push(...pmBlocksToBn(n.content));
    }
  }
  return out;
}

const isBlank = (b: BnBlock) =>
  b.type === "paragraph" &&
  !b.children.length &&
  b.content.every((c) => c.type === "text" && !c.text.trim());

/** Документ TipTap → блоки BlockNote; пустой документ — null. */
export function pmToBlocks(doc: PmNode | null | undefined): BnBlock[] | null {
  if (!doc) return null;
  const blocks = pmBlocksToBn(doc.content ?? []);
  while (blocks.length && isBlank(blocks[blocks.length - 1])) blocks.pop();
  while (blocks.length && isBlank(blocks[0])) blocks.shift();
  return blocks.length ? blocks : null;
}

/* ---------- BlockNote → TipTap ---------- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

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
  return (Object.keys(STYLE_MARK) as (keyof Styles)[])
    .filter((k) => styles[k] === true)
    .map((k) => ({ type: STYLE_MARK[k] }));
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
    } else if (c.type === "mention" && isRecord(c.props) && typeof c.props.name === "string")
      out.push(...textToPm(`@${c.props.name}`, []));
  }
  return out;
}

const LIST_OF: Record<string, string> = {
  bulletListItem: "bulletList",
  numberedListItem: "orderedList",
  checkListItem: "taskList",
};

export type BlocksToPm = {
  doc: PmNode;
  /** В документе были блоки, которых редактор окна не умеет (картинки, файлы…). */
  lossy: boolean;
};

/** Блоки BlockNote → документ TipTap (для правки в окне постановки). */
export function blocksToPm(blocks: unknown[] | null | undefined): BlocksToPm {
  let lossy = false;
  const convert = (list: unknown[]): PmNode[] => {
    const out: PmNode[] = [];
    for (const raw of list) {
      if (!isRecord(raw) || typeof raw.type !== "string") continue;
      const children = Array.isArray(raw.children) ? convert(raw.children) : [];
      const props = isRecord(raw.props) ? raw.props : {};
      const inline = inlineToPm(raw.content);
      const listType = LIST_OF[raw.type];
      if (listType) {
        const item: PmNode = {
          type: raw.type === "checkListItem" ? "taskItem" : "listItem",
          content: [{ type: "paragraph", content: inline }, ...children],
          ...(raw.type === "checkListItem" ? { attrs: { checked: props.checked === true } } : {}),
        };
        const last = out[out.length - 1];
        if (last?.type === listType) last.content!.push(item);
        else out.push({ type: listType, content: [item] });
        continue;
      }
      if (raw.type === "heading") {
        const level = Number(props.level) >= 3 ? 3 : 2;
        out.push({ type: "heading", attrs: { level }, content: inline });
      } else if (raw.type === "quote") {
        const last = out[out.length - 1];
        const p: PmNode = { type: "paragraph", content: inline };
        if (last?.type === "blockquote") last.content!.push(p);
        else out.push({ type: "blockquote", content: [p] });
      } else if (raw.type === "paragraph" || raw.type === "toggleListItem") {
        out.push({ type: "paragraph", content: inline });
      } else {
        lossy = true;
        if (inline.length) out.push({ type: "paragraph", content: inline });
      }
      out.push(...children);
    }
    return out;
  };
  const content = convert(blocks ?? []);
  return {
    doc: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] },
    lossy,
  };
}

/** Что положить в редактор окна: описание шаблона или сообщения (или пусто). */
export function descriptionDraft(blocks: unknown[] | null | undefined): {
  doc: PmNode | null;
  lossy: boolean;
} {
  if (!blocks?.length) return { doc: null, lossy: false };
  return blocksToPm(blocks);
}
