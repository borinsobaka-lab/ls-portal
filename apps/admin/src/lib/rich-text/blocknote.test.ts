import { describe, expect, test } from "bun:test";

import { readerProblem } from "@/lib/kb/reader-doc";
import {
  blocksToPm,
  descriptionDraft,
  embedLabel,
  inlineLabel,
  pmToBlocks,
  type PmNode,
} from "./blocknote";

const t = (text: string, marks?: string[]): PmNode =>
  marks ? { type: "text", text, marks: marks.map((type) => ({ type })) } : { type: "text", text };
const p = (...content: PmNode[]): PmNode => ({ type: "paragraph", content });

const DOC: PmNode = {
  type: "doc",
  content: [
    { type: "paragraph" },
    { type: "heading", attrs: { level: 2 }, content: [t("План")] },
    p(
      t("Сделать "),
      t("жирно", ["bold"]),
      t(" и "),
      t("курсив", ["italic"]),
      { type: "hardBreak" },
      t("дальше"),
    ),
    p({
      type: "text",
      text: "ссылка",
      marks: [{ type: "link", attrs: { href: "https://ladyfitpro.ru" } }],
    }),
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            p(t("раз")),
            { type: "bulletList", content: [{ type: "listItem", content: [p(t("вложенный"))] }] },
          ],
        },
        { type: "listItem", content: [p(t("два"))] },
      ],
    },
    { type: "orderedList", content: [{ type: "listItem", content: [p(t("первый"))] }] },
    {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { checked: true }, content: [p(t("готово"))] },
        { type: "taskItem", attrs: { checked: false }, content: [p(t("нет"))] },
      ],
    },
    { type: "blockquote", content: [p(t("цитата"))] },
    { type: "paragraph" },
  ],
};

describe("описание задачи: TipTap ↔ BlockNote", () => {
  test("в блоки — без пустых строк по краям, с id, понятно показу карточки", () => {
    const blocks = pmToBlocks(DOC)!;
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "bulletListItem",
      "bulletListItem",
      "numberedListItem",
      "checkListItem",
      "checkListItem",
      "quote",
    ]);
    expect(blocks.every((b) => b.id)).toBe(true);
    expect(blocks[0].props).toEqual({ level: 2 });
    expect(blocks[1].content).toEqual([
      { type: "text", text: "Сделать ", styles: {} },
      { type: "text", text: "жирно", styles: { bold: true } },
      { type: "text", text: " и ", styles: {} },
      { type: "text", text: "курсив", styles: { italic: true } },
      { type: "text", text: "\n", styles: {} },
      { type: "text", text: "дальше", styles: {} },
    ]);
    expect(blocks[2].content).toEqual([
      {
        type: "link",
        href: "https://ladyfitpro.ru",
        content: [{ type: "text", text: "ссылка", styles: {} }],
      },
    ]);
    expect(blocks[3].children.map((c) => c.type)).toEqual(["bulletListItem"]);
    expect(blocks[6].props).toEqual({ checked: true });
    expect(readerProblem(blocks)).toBeNull();
  });

  test("пустой документ — без описания", () => {
    expect(pmToBlocks(null)).toBeNull();
    expect(pmToBlocks({ type: "doc", content: [{ type: "paragraph" }] })).toBeNull();
    expect(descriptionDraft(null)).toBeNull();
  });

  test("обратно — те же списки и оформление", () => {
    const blocks = pmToBlocks(DOC)!;
    const back = blocksToPm(blocks);
    expect(back.content!.map((n) => n.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
    ]);
    // И снова в блоки — то же самое, с теми же id.
    expect(pmToBlocks(back)).toEqual(blocks);
  });

  test("картинки, таблицы, упоминания, цвета и свойства блоков не теряются", () => {
    const original = [
      {
        id: "p1",
        type: "paragraph",
        props: { textAlignment: "center", textColor: "red" },
        content: [
          { type: "text", text: "Привет ", styles: { textColor: "blue", bold: true } },
          { type: "mention", props: { userId: "u1", name: "Анна" } },
          { type: "text", text: " подчёркнуто", styles: { underline: true } },
        ],
        children: [],
      },
      {
        id: "img",
        type: "image",
        props: { url: "kbfile:tasks/1/a.png", name: "a.png", previewWidth: 300 },
        children: [],
      },
      {
        id: "tbl",
        type: "table",
        props: {},
        content: { type: "tableContent", rows: [{ cells: [["x"]] }] },
        children: [],
      },
      {
        id: "l1",
        type: "checkListItem",
        props: { checked: true, backgroundColor: "yellow" },
        content: [{ type: "text", text: "пункт", styles: {} }],
        children: [],
      },
    ];
    const pm = blocksToPm(original);
    expect(pm.content!.map((n) => n.type)).toEqual(["paragraph", "bnBlock", "bnBlock", "taskList"]);
    expect(pmToBlocks(pm)).toEqual(original);
    expect(readerProblem(pmToBlocks(pm))).toBeNull();
  });

  test("разделённый абзац не повторяет id", () => {
    const blocks = pmToBlocks({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { bnId: "same" }, content: [t("раз")] },
        { type: "paragraph", attrs: { bnId: "same" }, content: [t("два")] },
      ],
    })!;
    expect(blocks[0].id).toBe("same");
    expect(blocks[1].id).not.toBe("same");
  });

  test("подписи плашек", () => {
    expect(embedLabel({ type: "image", props: { name: "фото.png" } })).toBe("Картинка: фото.png");
    expect(embedLabel({ type: "table", props: {} })).toBe("Таблица");
    expect(inlineLabel({ type: "mention", props: { name: "Анна" } })).toBe("@Анна");
  });
});
