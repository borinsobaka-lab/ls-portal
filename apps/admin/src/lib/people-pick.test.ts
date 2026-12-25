import { expect, test } from "bun:test";

import type { CompanyPerson, CompanyUnit } from "@/lib/company";
import {
  filterRows,
  NO_UNIT,
  pickRows,
  roleOptions,
  unitOptions,
  unavailableOf,
} from "@/lib/people-pick";

const unit = (id: string, parent_id: string | null, sort_order = 0): CompanyUnit => ({
  id,
  parent_id,
  name: `Отдел ${id}`,
  description: null,
  sort_order,
  members: [],
});
const person = (user_id: string, full_name: string, units: string[]): CompanyPerson => ({
  user_id,
  full_name,
  avatar_url: null,
  email: `${user_id}@x.ru`,
  phone: null,
  user_type: null,
  position_id: null,
  position_name: "Менеджер",
  units: units.map((id) => ({ id, name: `Отдел ${id}`, role: "member" })),
  clubs: [],
  cities: [],
  last_seen_at: null,
  visible: true,
  can_message: true,
  can_task: true,
  can_watch: true,
  can_meet: true,
});

const units = [unit("b", null, 2), unit("a", null, 1), unit("a1", "a"), unit("empty", "a", 1)];
const company = [
  person("1", "Анна Петрова", ["a"]),
  person("2", "Борис Зелёный", ["a1", "a"]),
  person("3", "Вера", ["b"]),
  person("4", "Глеб", []),
];

test("дерево: порядок, вложенность, число людей без повторов, пустых нет", () => {
  expect(unitOptions(units, pickRows(company))).toEqual([
    { id: "a", name: "Отдел a", depth: 0, count: 2 },
    { id: "a1", name: "Отдел a1", depth: 1, count: 1 },
    { id: "b", name: "Отдел b", depth: 0, count: 1 },
  ]);
});

test("фильтр: подразделение вместе с нижними, без подразделения, поиск, исключённые", () => {
  const rows = pickRows(company);
  const ids = (f: Parameters<typeof filterRows>[2]) =>
    filterRows(rows, units, f).map((r) => r.user_id);
  expect(ids({ query: "", unit: "a" })).toEqual(["1", "2"]);
  expect(ids({ query: "", unit: "a1" })).toEqual(["2"]);
  expect(ids({ query: "", unit: NO_UNIT })).toEqual(["4"]);
  expect(ids({ query: "зеленый", unit: "a" })).toEqual(["2"]);
  expect(ids({ query: "", unit: null, exclude: ["1", "3"] })).toEqual(["2", "4"]);
});

test("свой список: подразделения из справочника, поиск по своим словам", () => {
  const rows = pickRows(company, [
    { user_id: "2", full_name: "Борис", search: "b@ya.ru" },
    { user_id: "9", full_name: "Новый" },
  ]);
  expect(filterRows(rows, units, { query: "ya.ru", unit: "a" }).map((r) => r.user_id)).toEqual([
    "2",
  ]);
  expect(filterRows(rows, units, { query: "", unit: NO_UNIT }).map((r) => r.user_id)).toEqual([
    "9",
  ]);
});

test("свой сохранённый список: только его люди, недоступные — отдельно", () => {
  const rows = pickRows(company);
  const only = ["2", "4", "ушёл"];
  expect(filterRows(rows, units, { query: "", unit: null, only }).map((r) => r.user_id)).toEqual([
    "2",
    "4",
  ]);
  expect(unavailableOf(only, rows)).toEqual(["ушёл"]);
  // Уже в чате или в задаче — исключён намеренно, а не «недоступен».
  expect(unavailableOf(only, rows, ["ушёл"])).toEqual([]);
});

test("кого человек не видит — не «Без подразделения»", () => {
  const rows = pickRows(company.map((p) => ({ ...p, visible: p.user_id !== "4" })));
  expect(filterRows(rows, units, { query: "", unit: NO_UNIT })).toEqual([]);
});

test("роли: число кандидатов, пустых нет, фильтр — и у найденного по имени", () => {
  const roles = [
    { id: "r1", name: "Руководитель", user_ids: ["1", "3", "чужой"], color: "#2563eb" },
    { id: "r2", name: "Партнёр", user_ids: ["чужой"], color: null },
  ];
  const rows = pickRows(company);
  expect(roleOptions(roles, rows)).toEqual([
    { id: "r1", name: "Руководитель", color: "#2563eb", count: 2 },
  ]);
  const ids = (list: typeof rows, query = "") =>
    filterRows(list, units, { query, unit: null, role: roles[0].user_ids }).map((r) => r.user_id);
  expect(ids(rows)).toEqual(["1", "3"]);
  expect(ids(rows, "вера")).toEqual(["3"]);
  expect(ids(pickRows(company, [{ user_id: "фио", full_name: "Вера" }]))).toEqual(["фио"]);
});
