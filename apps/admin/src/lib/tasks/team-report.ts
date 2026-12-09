/**
 * Отчёт руководителя («Задачи» → «Подчинённые», RPC task_team_report) без
 * React: период, итоги, разрез по подразделениям, порядок, выгрузка в CSV
 * (открывается в Excel).
 */
import { addDays } from "./logic";

export type TeamReportRow = {
  user_id: string;
  /** Подразделения человека из области отчёта. */
  units: string[];
  /** Сейчас. */
  open: number;
  overdue: number;
  review: number;
  /** За период. */
  closed: number;
  on_time: number;
  late: number;
  moves: number;
  returns: number;
};

export type TeamReportUnit = { id: string; name: string; parent_id: string | null };

export type TeamReport = {
  from: string;
  to: string;
  /** «Администратор задач» — может смотреть всю компанию. */
  can_all: boolean;
  all: boolean;
  units: TeamReportUnit[];
  people: TeamReportRow[];
};

export type TeamTotals = Omit<TeamReportRow, "user_id" | "units">;

export type PeriodPreset = "7" | "30" | "90" | "range";

export const PERIOD_OPTIONS: { value: PeriodPreset; label: string }[] = [
  { value: "7", label: "7 дней" },
  { value: "30", label: "30 дней" },
  { value: "90", label: "90 дней" },
  { value: "range", label: "Период" },
];

/** Дни периода: готовый — до сегодня включительно, свой — как задан. */
export function periodRange(
  preset: PeriodPreset,
  today: string,
  from?: string,
  to?: string,
): { from: string; to: string } {
  if (preset === "range") {
    const end = to && to <= today ? to : today;
    const start = from && from <= end ? from : addDays(end, -29);
    // База не считает больше года.
    return { from: start < addDays(end, -366) ? addDays(end, -366) : start, to: end };
  }
  return { from: addDays(today, -(Number(preset) - 1)), to: today };
}

const ZERO: TeamTotals = {
  open: 0,
  overdue: 0,
  review: 0,
  closed: 0,
  on_time: 0,
  late: 0,
  moves: 0,
  returns: 0,
};
const KEYS = Object.keys(ZERO) as (keyof TeamTotals)[];

export function teamTotals(rows: TeamTotals[]): TeamTotals {
  const sum = { ...ZERO };
  for (const r of rows) for (const k of KEYS) sum[k] += r[k];
  return sum;
}

/** Доля закрытых в срок среди закрытых со сроком, %; без таких задач — null. */
export function onTimePct(r: Pick<TeamTotals, "on_time" | "late">): number | null {
  const withDeadline = r.on_time + r.late;
  return withDeadline > 0 ? Math.round((r.on_time * 100) / withDeadline) : null;
}

export const pctText = (pct: number | null) => (pct === null ? "—" : `${pct}%`);

/** Без подразделения в области отчёта. */
export const NO_UNIT = "none";

export type UnitRow = TeamTotals & { id: string; name: string; people: number };

/** Строка на подразделение: люди, которые в нём состоят (не в дочерних). */
export function unitRows(report: Pick<TeamReport, "units" | "people">): UnitRow[] {
  const out: UnitRow[] = [];
  for (const u of report.units) {
    const rows = report.people.filter((p) => p.units.includes(u.id));
    if (rows.length) out.push({ id: u.id, name: u.name, people: rows.length, ...teamTotals(rows) });
  }
  const rest = report.people.filter((p) => p.units.length === 0);
  if (rest.length)
    out.push({ id: NO_UNIT, name: "Без подразделения", people: rest.length, ...teamTotals(rest) });
  return out;
}

/** Люди подразделения (`NO_UNIT` — без подразделения, пусто — все). */
export function peopleOfUnit(people: TeamReportRow[], unit: string | undefined): TeamReportRow[] {
  if (!unit) return people;
  if (unit === NO_UNIT) return people.filter((p) => p.units.length === 0);
  return people.filter((p) => p.units.includes(unit));
}

export type TeamSortKey = keyof TeamTotals | "name" | "pct";
export type TeamSort = { key: TeamSortKey; desc: boolean };

/** Порядок строк; при равенстве — по имени. Без доли «в срок» — в конце. */
export function sortTeamRows<T extends TeamTotals & { name: string }>(
  rows: T[],
  sort: TeamSort,
): T[] {
  const value = (r: T): number | string | null =>
    sort.key === "name" ? r.name : sort.key === "pct" ? onTimePct(r) : r[sort.key];
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    let cmp = 0;
    if (x === null || y === null) {
      if (x !== y) return x === null ? 1 : -1;
    } else if (typeof x === "string" || typeof y === "string") {
      cmp = String(x).localeCompare(String(y), "ru");
    } else cmp = x - y;
    if (cmp !== 0) return sort.desc ? -cmp : cmp;
    return a.name.localeCompare(b.name, "ru");
  });
}

export const TEAM_COLUMNS: { key: keyof TeamTotals | "pct"; title: string; hint: string }[] = [
  { key: "open", title: "В работе", hint: "Открытые задачи, где человек исполнитель, — сейчас" },
  { key: "overdue", title: "Просрочено", hint: "Из них с прошедшим сроком — сейчас" },
  { key: "review", title: "На проверке", hint: "Сданы и ждут проверки постановщика — сейчас" },
  { key: "closed", title: "Закрыто", hint: "Завершено за период" },
  {
    key: "pct",
    title: "В срок",
    hint: "Доля сданных в срок среди закрытых задач со сроком. Момент сдачи — отправка на проверку или завершение",
  },
  {
    key: "moves",
    title: "Переносы",
    hint: "Сколько раз исполнитель переносил срок на позже за период",
  },
  { key: "returns", title: "Возвраты", hint: "Сколько раз задачу вернули с проверки за период" },
];

const cell = (v: string | number) => {
  const s = String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV для Excel: «;», первая строка — период. BOM добавляет сохранение. */
export function teamReportCsv(
  rows: (TeamTotals & { name: string; unit?: string })[],
  period: { from: string; to: string },
  first: "Сотрудник" | "Подразделение",
): string {
  const ru = (d: string) => d.split("-").reverse().join(".");
  const withUnit = first === "Сотрудник";
  const head = [
    first,
    ...(withUnit ? ["Подразделение"] : []),
    "В работе",
    "Просрочено",
    "На проверке",
    "Закрыто за период",
    "В срок",
    "С опозданием",
    "В срок, %",
    "Переносы срока",
    "Возвраты с проверки",
  ];
  const line = (r: TeamTotals & { name: string; unit?: string }) => [
    r.name,
    ...(withUnit ? [r.unit ?? ""] : []),
    r.open,
    r.overdue,
    r.review,
    r.closed,
    r.on_time,
    r.late,
    onTimePct(r) ?? "",
    r.moves,
    r.returns,
  ];
  return [
    [`Задачи: отчёт за ${ru(period.from)}–${ru(period.to)}`],
    head,
    ...rows.map(line),
    line({ name: "Итого", ...teamTotals(rows) }),
  ]
    .map((l) => l.map(cell).join(";"))
    .join("\r\n");
}

/** Сохранить текст файлом CSV (с BOM — Excel читает кириллицу). */
export function saveCsv(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob(["﻿", text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
