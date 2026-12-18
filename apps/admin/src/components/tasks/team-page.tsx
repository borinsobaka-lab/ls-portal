/**
 * «Подчинённые» — отчёт руководителя (TASKS_CHATS_PLAN.md, 4.11; правки перед
 * сдачей 2026-12-09): люди подразделений, где я руководитель или
 * заместитель, и ниже; «Администратору задач» — и вся компания. Сейчас — в
 * работе, просрочено, на проверке; за период — закрыто, доля в срок,
 * переносы срока, возвраты с проверки. Разрез по людям или подразделениям,
 * порядок — щелчком по колонке, число — переход к этим задачам в списке,
 * выгрузка в CSV для Excel. Состояние — в адресе.
 */
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Download } from "lucide-react";

import { AdminShell } from "@/components/admin-shell";
import { TableSkeletonRows } from "@/components/skeletons";
import { TableToolbar } from "@/components/table-toolbar";
import { PersonLine } from "@/components/tasks/task-bits";
import { TransferDialog } from "@/components/tasks/transfer-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatTile } from "@/components/ui/stat-tile";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePeople } from "@/lib/chats/people";
import { teamReportQuery, useTaskClock } from "@/lib/tasks/data";
import { localDay } from "@/lib/tasks/logic";
import {
  NO_UNIT,
  onTimePct,
  pctText,
  peopleOfUnit,
  PERIOD_OPTIONS,
  periodRange,
  saveCsv,
  sortTeamRows,
  TEAM_COLUMNS,
  teamReportCsv,
  teamTotals,
  unitRows,
  type PeriodPreset,
  type TeamSort,
  type TeamSortKey,
  type TeamTotals,
} from "@/lib/tasks/team-report";
import type { TaskFilters } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export type TeamSearch = {
  /** Период: 7 / 90 дней или свой; нет — 30 дней. */
  p?: Exclude<PeriodPreset, "30">;
  from?: string;
  to?: string;
  unit?: string;
  /** Вся компания («Администратор задач»). */
  all?: boolean;
  /** Строки — подразделения, а не люди. */
  by?: "units";
};

const ALL = "all";
const ruDay = (d: string) => d.split("-").reverse().join(".");

type Row = TeamTotals & { id: string; name: string; unit?: string; people?: number };

export function TeamPage({
  search,
  onSearch,
}: {
  search: TeamSearch;
  onSearch: (s: TeamSearch) => void;
}) {
  const { name } = usePeople();
  const { tz } = useTaskClock();
  const today = localDay(new Date(), tz);
  const preset: PeriodPreset = search.p ?? "30";
  const period = periodRange(preset, today, search.from, search.to);
  const { data, isPending, isFetching } = useQuery(
    teamReportQuery(period.from, period.to, !!search.all),
  );
  const [sort, setSort] = useState<TeamSort>({ key: "overdue", desc: true });
  // Передача задач: окно открыто — для человека строки или с выбором человека.
  const [transfer, setTransfer] = useState<{ from?: string } | null>(null);
  const byUnits = search.by === "units";
  const set = (patch: Partial<TeamSearch>) => onSearch({ ...search, ...patch });

  const unitName = useMemo(
    () => new Map((data?.units ?? []).map((u) => [u.id, u.name])),
    [data?.units],
  );
  const scoped = useMemo(
    () => peopleOfUnit(data?.people ?? [], byUnits ? undefined : search.unit),
    [data?.people, search.unit, byUnits],
  );
  const rows = useMemo<Row[]>(() => {
    const list: Row[] = byUnits
      ? unitRows({ units: data?.units ?? [], people: data?.people ?? [] })
      : scoped.map((p) => ({
          ...p,
          id: p.user_id,
          name: name(p.user_id),
          unit: p.units
            .map((u) => unitName.get(u) ?? "")
            .filter(Boolean)
            .join(", "),
        }));
    return sortTeamRows(list, sort);
  }, [byUnits, data?.units, data?.people, scoped, name, unitName, sort]);
  const totals = teamTotals(byUnits ? (data?.people ?? []) : scoped);
  const pct = onTimePct(totals);

  // Переход к задачам человека в списке: мои подразделения или вся компания.
  const tasksOf = (userId: string, extra: TaskFilters = {}): TaskFilters => ({
    ...(data?.all ? { all: true } : { team: true }),
    assignee: userId,
    ...extra,
  });
  const drill: Partial<Record<TeamSortKey, TaskFilters>> = {
    open: {},
    overdue: { deadline: "overdue" },
    review: { status: ["review"] },
    closed: { zfrom: period.from, zto: period.to },
  };
  const head = (key: TeamSortKey) => ({
    sortDir: sort.key === key ? (sort.desc ? ("desc" as const) : ("asc" as const)) : null,
    onSort: () =>
      setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" })),
  });
  const value = (r: TeamTotals, key: keyof TeamTotals | "pct") =>
    key === "pct" ? pctText(onTimePct(r)) : r[key];

  return (
    <AdminShell
      dock
      title="Подчинённые"
      actions={
        <>
          <Button variant="outline" onClick={() => setTransfer({})}>
            <ArrowLeftRight className="size-4" /> Передать задачи
          </Button>
          <Button
            variant="outline"
            disabled={rows.length === 0}
            onClick={() =>
              saveCsv(
                teamReportCsv(rows, period, byUnits ? "Подразделение" : "Сотрудник"),
                `Задачи ${period.from} — ${period.to}.csv`,
              )
            }
          >
            <Download className="size-4" /> Выгрузить в Excel
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <TableToolbar
          tabs={
            <SegmentedControl
              aria-label="Период"
              value={preset}
              onChange={(v: PeriodPreset) =>
                set({
                  p: v === "30" ? undefined : v,
                  from: v === "range" ? period.from : undefined,
                  to: v === "range" ? period.to : undefined,
                })
              }
              options={PERIOD_OPTIONS}
            />
          }
        >
          {preset === "range" && (
            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                className="w-40"
                aria-label="Период с"
                max={period.to}
                value={period.from}
                onChange={(e) => set({ from: e.target.value || undefined })}
              />
              <span className="text-muted-foreground">—</span>
              <Input
                type="date"
                className="w-40"
                aria-label="Период по"
                max={today}
                value={period.to}
                onChange={(e) => set({ to: e.target.value || undefined })}
              />
            </div>
          )}
          <SegmentedControl
            aria-label="Строки отчёта"
            value={byUnits ? "units" : "people"}
            onChange={(v: "people" | "units") => set({ by: v === "units" ? "units" : undefined })}
            options={[
              { value: "people", label: "Люди" },
              { value: "units", label: "Подразделения" },
            ]}
          />
          {!byUnits && (data?.units.length ?? 0) > 1 && (
            <Select
              value={search.unit ?? ALL}
              onValueChange={(v) => set({ unit: v === ALL ? undefined : v })}
            >
              <SelectTrigger className="w-56" aria-label="Подразделение">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Все подразделения</SelectItem>
                {data?.units.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
                <SelectItem value={NO_UNIT}>Без подразделения</SelectItem>
              </SelectContent>
            </Select>
          )}
          {data?.can_all && (
            <div className="flex h-10 items-center gap-2 px-1">
              <Switch
                id="team-all"
                checked={!!search.all}
                onCheckedChange={(v) => set({ all: v || undefined, unit: undefined })}
              />
              <Label htmlFor="team-all" className="cursor-pointer whitespace-nowrap">
                Вся компания
              </Label>
            </div>
          )}
        </TableToolbar>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
          <StatTile label="В работе" value={totals.open} loading={isPending} />
          <StatTile
            label="Просрочено"
            value={totals.overdue}
            tone={totals.overdue > 0 ? "negative" : "default"}
            loading={isPending}
          />
          <StatTile label="На проверке" value={totals.review} loading={isPending} />
          <StatTile label="Закрыто за период" value={totals.closed} loading={isPending} />
          <StatTile
            label="В срок"
            value={pctText(pct)}
            tone={pct !== null && pct < 70 ? "warning" : "default"}
            note={
              pct === null
                ? "Нет закрытых задач со сроком"
                : `${totals.on_time} из ${totals.on_time + totals.late} со сроком`
            }
            loading={isPending}
          />
          <StatTile label="Переносы срока" value={totals.moves} loading={isPending} />
          <StatTile label="Возвраты с проверки" value={totals.returns} loading={isPending} />
        </div>

        <div
          className={cn(
            "rounded-lg border bg-background transition-opacity",
            isFetching && !isPending && "opacity-70",
          )}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead {...head("name")}>{byUnits ? "Подразделение" : "Сотрудник"}</TableHead>
                {byUnits && <TableHead className="w-24 text-right">Людей</TableHead>}
                {TEAM_COLUMNS.map((c) => (
                  <TableHead key={c.key} className="w-32 text-right" tip={c.hint} {...head(c.key)}>
                    {c.title}
                  </TableHead>
                ))}
                {!byUnits && <TableHead className="w-10" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isPending ? (
                <TableSkeletonRows rows={6} columns={TEAM_COLUMNS.length + 1} />
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={TEAM_COLUMNS.length + 3}
                    className="py-10 text-center text-muted-foreground"
                  >
                    {search.unit
                      ? "В этом подразделении никого нет."
                      : "Здесь — люди подразделений, где вы руководитель или заместитель (оргструктура в «Компании»)."}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      {byUnits ? (
                        <button
                          type="button"
                          className="text-left font-medium hover:underline"
                          title="Показать людей подразделения"
                          onClick={() => set({ by: undefined, unit: r.id })}
                        >
                          {r.name}
                        </button>
                      ) : (
                        <Link
                          to="/tasks"
                          search={tasksOf(r.id)}
                          className="block hover:underline"
                          title="Задачи сотрудника"
                        >
                          <PersonLine id={r.id} />
                          {r.unit && (
                            <span className="block truncate pl-9 text-xs text-muted-foreground">
                              {r.unit}
                            </span>
                          )}
                        </Link>
                      )}
                    </TableCell>
                    {byUnits && <TableCell className="text-right">{r.people}</TableCell>}
                    {TEAM_COLUMNS.map((c) => {
                      const v = value(r, c.key);
                      const to = !byUnits && v !== 0 ? drill[c.key] : undefined;
                      const p = c.key === "pct" ? onTimePct(r) : null;
                      return (
                        <TableCell
                          key={c.key}
                          className={cn(
                            "text-right",
                            c.key === "overdue" &&
                              r.overdue > 0 &&
                              "font-semibold text-destructive",
                            c.key === "pct" && p !== null && p < 70 && "text-amber-700",
                            v === 0 && "text-muted-foreground",
                          )}
                        >
                          {to ? (
                            <Link
                              to="/tasks"
                              search={tasksOf(r.id, to)}
                              className="hover:underline"
                            >
                              {v}
                            </Link>
                          ) : (
                            v
                          )}
                        </TableCell>
                      );
                    })}
                    {!byUnits && (
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Передать задачи: ${r.name}`}
                          title="Передать задачи сотрудника"
                          disabled={r.open + r.review === 0}
                          onClick={() => setTransfer({ from: r.id })}
                        >
                          <ArrowLeftRight className="size-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground">
          Период — {ruDay(period.from)}–{ruDay(period.to)}. «В работе», «Просрочено» и «На проверке»
          — на сейчас; остальное — за период. Считаются задачи, где человек исполнитель.
        </p>
      </div>
      <TransferDialog open={!!transfer} from={transfer?.from} onClose={() => setTransfer(null)} />
    </AdminShell>
  );
}
