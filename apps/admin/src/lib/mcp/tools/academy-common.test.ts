import { describe, expect, test } from "bun:test";

import {
  applyLessonEdits,
  fullTextProblem,
  LESSON_WINDOW,
  lessonPage,
} from "./academy-common.server";

describe("текст урока частями", () => {
  test("короткий текст — одной частью, без признаков продолжения", () => {
    const page = lessonPage("Абзац один\n\nАбзац два", 0, 1000);
    expect(page.text).toBe("Абзац один\n\nАбзац два");
    expect(page.next_offset).toBeUndefined();
    expect(page.part).toBeUndefined();
    expect(page.total_chars).toBe(21);
  });

  test("длинный — рвётся по границе блока, части склеиваются без потерь", () => {
    const blocks = Array.from({ length: 200 }, (_, i) => `Абзац ${i} ${"я".repeat(40)}`);
    const md = blocks.join("\n\n");
    const parts: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page = lessonPage(md, offset, 1000);
      expect(page.text.length).toBeLessThanOrEqual(1000);
      parts.push(page.text);
      offset = page.next_offset;
    }
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.join("\n\n")).toBe(md);
    // Ни один абзац не разрезан.
    for (const part of parts) for (const b of part.split("\n\n")) expect(blocks).toContain(b);
  });

  test("признаки продолжения стоят перед текстом", () => {
    const page = lessonPage(`${"а".repeat(600)}\n\n${"б".repeat(600)}`, 0, 1000);
    expect(Object.keys(page).at(-1)).toBe("text");
    expect(page.next_offset).toBe(602);
  });

  test("offset за концом текста — пустая часть", () => {
    expect(lessonPage("текст", 100, 1000)).toMatchObject({ text: "", total_chars: 5 });
  });
});

describe("точечная правка урока", () => {
  test("заменяет единственный фрагмент и дописывает в конец", () => {
    expect(applyLessonEdits("Раз\n\nДва", [{ find: "Два", replace: "Две $1" }], " Три ")).toBe(
      "Раз\n\nДве $1\n\nТри",
    );
  });
  test("пустая замена удаляет фрагмент; правки идут по порядку", () => {
    expect(
      applyLessonEdits("a b c", [
        { find: " b", replace: "" },
        { find: "a c", replace: "ac" },
      ]),
    ).toBe("ac");
  });
  test("нет фрагмента или он не один — отказ", () => {
    expect(() => applyLessonEdits("текст", [{ find: "нет", replace: "" }])).toThrow(/не найден/);
    expect(() => applyLessonEdits("а а", [{ find: "а", replace: "б" }])).toThrow(/встречается 2/);
  });
  test("дописать в пустой урок", () => {
    expect(applyLessonEdits("", [], "Начало")).toBe("Начало");
  });
});

describe("замена текста урока целиком", () => {
  test("короткий урок заменяется без флага", () => {
    expect(fullTextProblem(LESSON_WINDOW, 10, false)).toBeNull();
  });
  test("длинный — только с full_text и не заметно короче", () => {
    const long = LESSON_WINDOW + 1;
    expect(fullTextProblem(long, long, false)).toContain("full_text");
    expect(fullTextProblem(long, Math.floor(long * 0.5), true)).toContain("короче");
    expect(fullTextProblem(long, Math.ceil(long * 0.8), true)).toBeNull();
  });
});
