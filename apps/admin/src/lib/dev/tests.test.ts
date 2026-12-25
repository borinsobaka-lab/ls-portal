import { describe, expect, test } from "bun:test";

import {
  canFinish,
  commentParts,
  detailLines,
  devTestErrorText,
  hasHiddenComments,
  personProgressText,
  planProgress,
  splitPeople,
  toggleOpenPlan,
  withChecked,
  withFinished,
  type DevTestPlan,
} from "./tests";

const plan = (patch: Partial<DevTestPlan> = {}): DevTestPlan => ({
  id: "p",
  title: "Чаты",
  description: null,
  finished_at: null,
  items: [
    { id: "a", title: "Создать", details: "Личный\n\n  Группа ", checked: true },
    { id: "b", title: "Сообщения", details: null, checked: false },
  ],
  people: [
    { user_id: "me", checked: 1, finished_at: null },
    { user_id: "x", checked: 0, finished_at: null },
    { user_id: "y", checked: 2, finished_at: "2026-12-16T10:00:00Z" },
    { user_id: "z", checked: 2, finished_at: "2026-12-16T09:00:00Z" },
  ],
  comments_count: 0,
  comments: [],
  ...patch,
});

describe("«Что тестировать»", () => {
  test("описание строками, прогресс, «Закончить» только после всех", () => {
    expect(detailLines(plan().items[0].details)).toEqual(["Личный", "Группа"]);
    expect(detailLines(null)).toEqual([]);
    expect(planProgress(plan())).toEqual({ done: 1, total: 2 });
    expect(canFinish(plan())).toBe(false);
    const all = withChecked([plan()], "b", true, "me")[0];
    expect(canFinish(all)).toBe(true);
    expect(canFinish({ ...all, finished_at: "2026-12-16T11:00:00Z" })).toBe(false);
    expect(canFinish(plan({ items: [] }))).toBe(false);
  });

  test("кто протестировал и кто ещё тестирует", () => {
    const { finished, testing } = splitPeople(plan());
    expect(finished.map((p) => p.user_id)).toEqual(["z", "y"]);
    expect(testing.map((p) => p.user_id)).toEqual(["me", "x"]);
  });

  test("отметки и окончание — сразу на экране", () => {
    const [p] = withChecked([plan()], "b", true, "me");
    expect(p.items[1].checked).toBe(true);
    expect(p.people.find((x) => x.user_id === "me")?.checked).toBe(2);
    const [q] = withChecked([plan({ people: [] })], "b", true, "new");
    expect(q.people).toEqual([{ user_id: "new", checked: 1, finished_at: null }]);
    const same = plan();
    expect(withChecked([same], "a", true, "me")[0]).toBe(same);
    const [f] = withFinished([p], "p", "2026-12-16T12:00:00Z", "me");
    expect(f.finished_at).toBe("2026-12-16T12:00:00Z");
    expect(splitPeople(f).finished.map((x) => x.user_id)).toContain("me");
    expect(withFinished([f], "p", null, "me")[0].finished_at).toBeNull();
  });

  test("ошибки базы — понятным текстом", () => {
    expect(devTestErrorText("dev_test_incomplete")).toBe(
      "Отметьте все пункты, прежде чем закончить",
    );
    expect(devTestErrorText("что-то ещё")).toBe("что-то ещё");
  });
});

describe("свёрнутый чек-лист", () => {
  test("прогресс тестирующего", () => {
    expect(personProgressText({ user_id: "u", checked: 0, finished_at: null }, 6)).toBe(
      "не начинал(а)",
    );
    expect(personProgressText({ user_id: "u", checked: 3, finished_at: null }, 6)).toBe("3 из 6");
  });

  test("раскрытые помнятся без повторов", () => {
    expect(toggleOpenPlan([], "a", true)).toEqual(["a"]);
    expect(toggleOpenPlan(["a"], "a", true)).toEqual(["a"]);
    expect(toggleOpenPlan(["a", "b"], "a", false)).toEqual(["b"]);
  });
});

describe("комментарии чек-листа", () => {
  test("«Показать все» — только когда комментариев больше показанных", () => {
    const c = { id: "1" } as DevTestPlan["comments"][number];
    expect(hasHiddenComments(plan())).toBe(false);
    expect(hasHiddenComments(plan({ comments: [c, c], comments_count: 2 }))).toBe(false);
    expect(hasHiddenComments(plan({ comments: [c, c], comments_count: 3 }))).toBe(true);
  });

  test("адреса в тексте — ссылками, знак препинания — нет", () => {
    expect(commentParts("просто текст")).toEqual([{ text: "просто текст" }]);
    expect(commentParts("см. https://a.ru/x?y=1. И всё")).toEqual([
      { text: "см. " },
      { text: "https://a.ru/x?y=1", href: "https://a.ru/x?y=1" },
      { text: ". И всё" },
    ]);
  });
});
