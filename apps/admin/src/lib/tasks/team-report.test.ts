import { describe, expect, test } from "bun:test";

import {
  NO_UNIT,
  onTimePct,
  peopleOfUnit,
  periodRange,
  sortTeamRows,
  teamReportCsv,
  teamTotals,
  unitRows,
  type TeamReportRow,
} from "./team-report";

const row = (
  user_id: string,
  units: string[],
  patch: Partial<TeamReportRow> = {},
): TeamReportRow => ({
  user_id,
  units,
  open: 0,
  overdue: 0,
  review: 0,
  closed: 0,
  on_time: 0,
  late: 0,
  moves: 0,
  returns: 0,
  ...patch,
});

describe("отчёт руководителя", () => {
  test("период: готовый — до сегодня, свой — не дальше сегодня и не больше года", () => {
    expect(periodRange("7", "2026-12-09")).toEqual({ from: "2026-12-03", to: "2026-12-09" });
    expect(periodRange("30", "2026-12-09")).toEqual({ from: "2026-11-10", to: "2026-12-09" });
    expect(periodRange("range", "2026-12-09", "2026-11-01", "2026-11-30")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(periodRange("range", "2026-12-09", "2026-12-20", "2027-01-01").to).toBe("2026-12-09");
    expect(periodRange("range", "2026-12-09", "2020-01-01", "2026-12-09").from).toBe("2025-12-08");
  });

  test("доля в срок — только по задачам со сроком", () => {
    expect(onTimePct({ on_time: 3, late: 1 })).toBe(75);
    expect(onTimePct({ on_time: 0, late: 0 })).toBeNull();
  });

  test("итоги и разрез по подразделениям", () => {
    const people = [
      row("a", ["u1"], { open: 2, overdue: 1, closed: 4, on_time: 3, late: 1 }),
      row("b", ["u1", "u2"], { open: 1, closed: 2, on_time: 2 }),
      row("c", [], { open: 5 }),
    ];
    expect(teamTotals(people)).toMatchObject({
      open: 8,
      overdue: 1,
      closed: 6,
      on_time: 5,
      late: 1,
    });
    const units = [
      { id: "u1", name: "Маркетинг", parent_id: null },
      { id: "u2", name: "Таргет", parent_id: "u1" },
      { id: "u3", name: "Пусто", parent_id: null },
    ];
    expect(unitRows({ units, people }).map((u) => [u.name, u.people, u.open])).toEqual([
      ["Маркетинг", 2, 3],
      ["Таргет", 1, 1],
      ["Без подразделения", 1, 5],
    ]);
    expect(peopleOfUnit(people, "u2").map((p) => p.user_id)).toEqual(["b"]);
    expect(peopleOfUnit(people, NO_UNIT).map((p) => p.user_id)).toEqual(["c"]);
    expect(peopleOfUnit(people, undefined)).toHaveLength(3);
  });

  test("порядок: по колонке, без доли — в конце, при равенстве — по имени", () => {
    const rows = [
      { ...row("a", [], { overdue: 1, on_time: 1, late: 1 }), name: "Яна" },
      { ...row("b", [], { overdue: 3 }), name: "Борис" },
      { ...row("c", [], { overdue: 1, on_time: 1 }), name: "Анна" },
    ];
    expect(sortTeamRows(rows, { key: "overdue", desc: true }).map((r) => r.name)).toEqual([
      "Борис",
      "Анна",
      "Яна",
    ]);
    expect(sortTeamRows(rows, { key: "pct", desc: false }).map((r) => r.name)).toEqual([
      "Яна",
      "Анна",
      "Борис",
    ]);
    expect(sortTeamRows(rows, { key: "name", desc: false }).map((r) => r.name)).toEqual([
      "Анна",
      "Борис",
      "Яна",
    ]);
  });

  test("CSV: период, шапка, строки, итог; «;» в имени — в кавычках", () => {
    const csv = teamReportCsv(
      [
        {
          ...row("a", [], { open: 2, closed: 4, on_time: 3, late: 1 }),
          name: "Иванов; Иван",
          unit: "Маркетинг",
        },
      ],
      { from: "2026-12-01", to: "2026-12-07" },
      "Сотрудник",
    ).split("\r\n");
    expect(csv[0]).toBe("Задачи: отчёт за 01.12.2026–07.12.2026");
    expect(csv[1].split(";").slice(0, 3)).toEqual(["Сотрудник", "Подразделение", "В работе"]);
    expect(csv[2]).toBe('"Иванов; Иван";Маркетинг;2;0;0;4;3;1;75;0;0');
    expect(csv[3]).toBe("Итого;;2;0;0;4;3;1;75;0;0");
  });
});
