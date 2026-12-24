import { describe, expect, test } from "bun:test";

import { STEP_TEXT, summaryValues, templateSteps } from "./template-steps";
import { TEMPLATE_FIELDS } from "./templates";

const none = {
  assignees: [],
  head: null,
  coassignees: [],
  watchers: [],
  deadline: "",
  project: "",
  tags: [],
  description: null,
  checklists: [],
  files: [],
};

describe("«Упрощённый вид» постановки по шаблону", () => {
  test("пустой шаблон: название, исполнитель, срок, описание, проверка", () => {
    expect(templateSteps({ task: { title: "Дело" }, required: [] })).toEqual([
      "title",
      "assignee",
      "deadline",
      "description",
      "review",
    ]);
  });

  test("заполненное шаблоном не спрашиваем, обязательное — всегда, по порядку формы", () => {
    expect(
      templateSteps({
        task: { title: "Дело", assignees: ["a"], deadline_days: 2, tags: ["t"] },
        required: ["files", "deadline", "project"],
      }),
    ).toEqual(["title", "deadline", "project", "description", "files", "review"]);
  });

  test("у каждого поля шаблона есть вопрос", () => {
    for (const f of TEMPLATE_FIELDS) expect(STEP_TEXT[f.key].title).toBeTruthy();
  });

  test("проверка: заполненное словами, пустого нет", () => {
    expect(summaryValues(none, (id) => id)).toEqual({});
    expect(
      summaryValues(
        {
          ...none,
          assignees: ["a", "b"],
          deadline: "завтра, 18:00",
          description: [
            { type: "paragraph", content: [{ type: "text", text: "Счёт  на", styles: {} }] },
            { type: "paragraph", content: [{ type: "text", text: "аренду", styles: {} }] },
          ],
          checklists: [{ title: "", items: [{ text: "Раз" }, { text: " " }] }],
          files: ["счёт.pdf"],
        },
        (id) => ({ a: "Анна", b: "Борис" })[id] ?? id,
      ),
    ).toEqual({
      assignee: "Анна, Борис",
      deadline: "завтра, 18:00",
      description: "Счёт на аренду",
      checklists: "1 пункт",
      files: "счёт.pdf",
    });
  });
});
