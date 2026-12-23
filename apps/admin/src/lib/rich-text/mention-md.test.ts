import { describe, expect, test } from "bun:test";

import { mentionId, mentionMarkdown, readMention } from "./mention-md";

const ID = "0b9f3c1e-1111-4222-8333-444455556666";

describe("упоминание в Markdown", () => {
  test("туда и обратно", () => {
    const md = mentionMarkdown(ID, "Иванова Анна");
    expect(md).toBe(`[@Иванова Анна](mention:${ID})`);
    expect(readMention(`${md}, посмотри`)).toEqual({ raw: md, label: "Иванова Анна", id: ID });
  });
  test("скобки в имени не ломают ссылку", () => {
    expect(readMention(mentionMarkdown(ID, "Анна [Казань]"))?.id).toBe(ID);
  });
  test("обычная ссылка и чужой адрес — не упоминание", () => {
    expect(readMention("[@Анна](https://ya.ru)")).toBeNull();
    expect(readMention("[Анна](mention:1)")).toBeNull();
    expect(mentionId(`mention:${ID}`)).toBe(ID);
    expect(mentionId(`mention:${ID}?x`)).toBeNull();
    expect(mentionId("https://ya.ru")).toBeNull();
  });
});
