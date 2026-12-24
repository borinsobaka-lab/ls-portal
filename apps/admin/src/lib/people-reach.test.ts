import { expect, test } from "bun:test";

import {
  canReach,
  denyFromRows,
  denyRows,
  EMPTY_REACH,
  knownPerson,
  reachErrorText,
  sameReach,
  type RoleReach,
} from "@/lib/people-reach";

const flags = {
  visible: false,
  can_message: false,
  can_task: false,
  can_watch: false,
  can_meet: false,
};

test("доступность по виду и «знакомые» — хоть что-то можно", () => {
  expect(canReach({ ...flags, can_task: true }, "task")).toBe(true);
  expect(canReach({ ...flags, can_task: true }, "message")).toBe(false);
  expect(canReach({ ...flags, can_watch: true }, "watch")).toBe(true);
  expect(knownPerson(flags)).toBe(false);
  expect(knownPerson({ ...flags, can_meet: true })).toBe(true);
});

test("сравнение настроек роли: порядок целей не важен, цели «Все» и «Не задано» — тоже", () => {
  const list = (...ids: string[]): RoleReach => ({
    ...EMPTY_REACH,
    task: { mode: "list", targets: ids.map((id) => ({ type: "user", id })) },
  });
  expect(sameReach(list("1", "2"), list("2", "1"))).toBe(true);
  expect(sameReach(list("1"), list())).toBe(false);
  expect(sameReach(list(), EMPTY_REACH)).toBe(false);
  expect(
    sameReach(EMPTY_REACH, {
      ...EMPTY_REACH,
      see: { mode: null, targets: list("1").task.targets },
    }),
  ).toBe(true);
});

test("личные запреты: строки «кого × что» и обратно", () => {
  const deny = {
    see: [],
    message: [{ type: "user" as const, id: "a" }],
    task: [],
    meet: [
      { type: "user" as const, id: "a" },
      { type: "unit" as const, id: "u" },
    ],
  };
  const rows = denyRows(deny);
  expect(rows).toHaveLength(2);
  expect([...rows[0].kinds]).toEqual(["message", "meet"]);
  expect(denyFromRows(rows)).toEqual(deny);
});

test("отказ базы — словами, с именами", () => {
  expect(reachErrorText("reach_task", "Анна, Борис")).toBe(
    "Этим людям вам нельзя ставить задачи: Анна, Борис",
  );
  expect(reachErrorText("chat_forbidden")).toBeNull();
});
