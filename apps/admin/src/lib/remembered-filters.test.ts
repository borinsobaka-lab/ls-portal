import { expect, test } from "bun:test";

import {
  MAX_PAGES,
  emptyStore,
  parseStore,
  pickFilters,
  restoredSearch,
  sameShape,
  urlFilterKeys,
  withPage,
} from "./remembered-filters";

test("испорченное или чужого формата хранилище — пусто", () => {
  expect(parseStore(null)).toEqual(emptyStore());
  expect(parseStore("{не json")).toEqual(emptyStore());
  expect(parseStore(JSON.stringify({ format: 99, pages: { a: 1 } }))).toEqual(emptyStore());
  const ok = { format: 1, pages: { p: { at: 1, values: { a: "x" } } } };
  expect(parseStore(JSON.stringify(ok))).toEqual(ok);
});

test("пустые фильтры страницу забывают, лишние страницы уходят по давности", () => {
  let store = withPage(emptyStore(), "a", { x: "1" }, 1);
  store = withPage(store, "a", {}, 2);
  expect(store.pages.a).toBeUndefined();

  store = emptyStore();
  for (let i = 0; i < MAX_PAGES + 3; i++) store = withPage(store, `p${i}`, { x: "1" }, i);
  expect(Object.keys(store.pages)).toHaveLength(MAX_PAGES);
  expect(store.pages.p0).toBeUndefined();
  expect(store.pages.p2).toBeUndefined();
  expect(store.pages[`p${MAX_PAGES + 2}`]).toBeDefined();
});

test("значение подходит только того же вида", () => {
  expect(sameShape("club", "all")).toBe(true);
  expect(sameShape(3, "all")).toBe(false);
  expect(sameShape(true, false)).toBe(true);
  expect(sameShape(["a"], [])).toBe(true);
  expect(sameShape([1], [])).toBe(false);
  expect(sameShape("x", null)).toBe(true);
  expect(sameShape(null, "all")).toBe(false);
  expect(sameShape(undefined, "all")).toBe(false);
});

test("какие параметры адреса — фильтры страницы", () => {
  expect(urlFilterKeys("/tasks")).toContain("assignee");
  expect(urlFilterKeys("/tasks/")).toContain("assignee");
  expect(urlFilterKeys("/tasks")).not.toContain("q");
  expect(urlFilterKeys("/tasks/team")).toEqual(["p", "unit", "all", "by"]);
  expect(urlFilterKeys("/tasks/projects/abc")).toEqual(["view"]);
  expect(urlFilterKeys("/analytics/onec/sales")).not.toContain("start");
  expect(urlFilterKeys("/chats")).toBeNull();
  expect(urlFilterKeys("/tasks/1234/x")).toBeNull();
});

test("пустые значения фильтром не считаются", () => {
  expect(
    pickFilters({ a: "", b: [], c: null, d: "x", e: 0, q: "поиск" }, ["a", "b", "c", "d", "e"]),
  ).toEqual({
    d: "x",
    e: 0,
  });
  expect(
    pickFilters({ deadline: "range", role: "do" }, ["deadline", "role"], { deadline: ["range"] }),
  ).toEqual({
    role: "do",
  });
});

test("запомненное подставляется, только когда раздел открыт извне и без фильтров", () => {
  const saved = { role: "assignee", status: "in_progress", q: "старый поиск" };
  // Из меню другого раздела — подставляем (без поиска).
  expect(restoredSearch({ pathname: "/tasks", prevPathname: "/kb", search: {}, saved })).toEqual({
    role: "assignee",
    status: "in_progress",
  });
  // Первый заход во вкладке.
  expect(
    restoredSearch({ pathname: "/tasks", prevPathname: null, search: { task: 5 }, saved }),
  ).toEqual({ task: 5, role: "assignee", status: "in_progress" });
  // «Сбросить» на той же странице — не трогаем.
  expect(
    restoredSearch({ pathname: "/tasks", prevPathname: "/tasks", search: {}, saved }),
  ).toBeNull();
  // Ссылка уже с фильтром — как в ссылке.
  expect(
    restoredSearch({ pathname: "/tasks", prevPathname: "/kb", search: { role: "creator" }, saved }),
  ).toBeNull();
  // Нечего подставлять или страница не из списка.
  expect(
    restoredSearch({ pathname: "/tasks", prevPathname: "/kb", search: {}, saved: null }),
  ).toBeNull();
  expect(
    restoredSearch({ pathname: "/tasks", prevPathname: "/kb", search: {}, saved: { q: "x" } }),
  ).toBeNull();
  expect(restoredSearch({ pathname: "/chats", prevPathname: "/kb", search: {}, saved })).toBeNull();
});
