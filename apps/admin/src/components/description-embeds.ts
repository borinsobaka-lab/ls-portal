/**
 * Узлы редактора описания (`description-editor.tsx`) для описаний задачи —
 * документа BlockNote. Хранят то, чего в редакторе нет, без потерь (перевод —
 * lib/rich-text/blocknote.ts):
 * - `bnBlock` — блок целиком (картинка, файл, таблица, колонки…): картинка
 *   видна в тексте (`components/description-images.tsx`), прочее — плашка с
 *   подписью; их можно передвинуть или удалить, но не править;
 * - `bnInline` — строчный элемент (упоминание сотрудника) — плашка в строке;
 * - `bnStyle` — прочие стили текста BlockNote (цвет, подложка, подчёркивание);
 * - `bnId` / `bnProps` — id и свойства блока у абзаца, заголовка, пункта
 *   списка (при разделении абзаца не копируются: id не должен повториться).
 */
import { Extension, Mark, Node, ReactNodeViewRenderer } from "@tiptap/react";

import { BnBlockView } from "@/components/description-images";

import { embedLabel, inlineLabel } from "@/lib/rich-text/blocknote";

const json = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return "null";
  }
};
const parse = (text: string | null) => {
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
};

export const BnBlock = Node.create({
  name: "bnBlock",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      block: {
        default: null,
        parseHTML: (el) => parse(el.getAttribute("data-bn-block")),
        renderHTML: (attrs) => ({ "data-bn-block": json(attrs.block) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-bn-block]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      {
        ...HTMLAttributes,
        class: "md-embed",
        contenteditable: "false",
        title: "Правится в редакторе базы знаний — здесь можно передвинуть или удалить",
      },
      embedLabel(node.attrs.block),
    ];
  },
  // Картинка — картинкой в тексте (решение владельца 2026-12-18), прочее —
  // той же плашкой (`components/description-images.tsx`).
  addNodeView() {
    return ReactNodeViewRenderer(BnBlockView);
  },
});

export const BnInline = Node.create({
  name: "bnInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      inline: {
        default: null,
        parseHTML: (el) => parse(el.getAttribute("data-bn-inline")),
        renderHTML: (attrs) => ({ "data-bn-inline": json(attrs.inline) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-bn-inline]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      { ...HTMLAttributes, class: "md-embed-inline", contenteditable: "false" },
      inlineLabel(node.attrs.inline),
    ];
  },
});

export const BnStyle = Mark.create({
  name: "bnStyle",
  addAttributes() {
    return {
      styles: {
        default: null,
        parseHTML: (el) => parse(el.getAttribute("data-bn-style")),
        renderHTML: (attrs) => ({ "data-bn-style": json(attrs.styles) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-bn-style]" }];
  },
  renderHTML({ mark, HTMLAttributes }) {
    const s = (mark.attrs.styles ?? {}) as Record<string, unknown>;
    return ["span", { ...HTMLAttributes, class: s.underline ? "underline" : undefined }, 0];
  },
});

export const BnAttrs = Extension.create({
  name: "bnAttrs",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "listItem", "taskItem"],
        attributes: {
          bnId: { default: null, rendered: false, keepOnSplit: false },
          bnProps: { default: null, rendered: false, keepOnSplit: false },
        },
      },
    ];
  },
});

export const BLOCKNOTE_EXTENSIONS = [BnBlock, BnInline, BnStyle, BnAttrs];
