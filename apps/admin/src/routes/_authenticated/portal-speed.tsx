import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bug, Hourglass } from "lucide-react";
import { format } from "date-fns";
import { ru } from "date-fns/locale";

import { AdminShell } from "@/components/admin-shell";
import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import { formatNumber } from "@/lib/format";
import { PORTAL_NAME } from "@/lib/brand";
import { InfoNote } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusChip } from "@/components/ui/status-chip";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataPagination, usePagination } from "@/components/data-pagination";
import { TableSkeletonRows } from "@/components/skeletons";
import { TableToolbar } from "@/components/table-toolbar";
import { PortalSpeedPageSkeleton } from "@/components/page-skeletons";
import { useTableSort } from "@/hooks/use-table-sort";
import type { DeviceClass } from "@/lib/telemetry/logic";
import {
  formatMetric,
  formatMs,
  formatShare,
  METRICS,
  pageRows,
  PERCENTILES,
  periodDays,
  PERIODS,
  rateMetric,
  rateRequestMs,
  rateSlowShare,
  requestLabel,
  routeLabel,
  slowShare,
  type ErrorStat,
  type PageRow,
  type Percentile,
  type Period,
  type Rating,
  type RequestStat,
  type TelemetryOverview,
} from "@/lib/telemetry/report";

const TABS = [
  { value: "pages", label: "Страницы" },
  { value: "requests", label: "Запросы" },
  { value: "errors", label: "Ошибки" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const isTab = (v: unknown): v is Tab => TABS.some((t) => t.value === v);
// Без PERIODS из lib/telemetry/report.ts: проверка адреса остаётся во входном
// файле сборки и утянула бы весь модуль отчёта в общий app-core.
const asPeriod = (v: unknown): Period | undefined =>
  v === "day" || v === "week" || v === "month" ? v : undefined;

/**
 * «Управление» → «Портал» → «Скорость и ошибки» (2026-12-15): что портал сам
 * замерил у сотрудников — как быстро открываются страницы, какие запросы к
 * базе идут долго и какие ошибки случались в браузере. Только
 * суперадминистратору (право portal.admin; проверяет и база — RPC
 * portal_telemetry_overview). Сбор — lib/telemetry/, схема —
 * db/migrations/2026-12-15_z_portal_telemetry.sql. Вкладка и период — в адресе.
 */
export const Route = createFileRoute("/_authenticated/portal-speed")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab; period?: Period } => ({
    tab: isTab(search.tab) ? search.tab : undefined,
    period: asPeriod(search.period),
  }),
  head: () => ({ meta: [{ title: `Скорость и ошибки — ${PORTAL_NAME}` }] }),
  pendingComponent: PortalSpeedPageSkeleton,
  component: PortalSpeedPage,
});

const TIPS = {
  pageCount:
    "Сколько раз портал замерил эту страницу за период. Замеряется не каждое открытие, поэтому число меньше настоящего. При малом числе замеров цифрам верить рано.",
  requestCount:
    "Примерно сколько раз портал вызвал этот запрос за период: быстрые вызовы записываются выборочно и досчитываются.",
  requestP50: "За столько или быстрее выполняется половина вызовов.",
  requestP95: "Каждый двадцатый вызов идёт столько или дольше. Медленно — от 0,8 с.",
  requestSlow: "Какая часть вызовов шла дольше 0,8 с — человек в это время ждёт.",
  requestMax: "Самый долгий вызов за период.",
  errorCount:
    "Сколько раз ошибка пришла. Одна и та же ошибка у одного человека считается один раз за открытие портала.",
  errorUsers: "У скольких разных сотрудников она случилась.",
};

const DEVICES: { value: DeviceClass; label: string }[] = [
  { value: "desktop", label: "Компьютер" },
  { value: "phone", label: "Телефон" },
];

const RATING_TONE = { good: null, mid: "warning", bad: "negative" } as const;

/** Значение с подсветкой: терпимое — жёлтым, медленное — красным. */
function Rated({
  rating,
  title,
  children,
}: {
  rating: Rating | null;
  title?: string;
  children: ReactNode;
}) {
  const tone = rating ? RATING_TONE[rating] : null;
  if (!tone)
    return (
      <span className="tabular-nums" title={title}>
        {children}
      </span>
    );
  return (
    <StatusChip tone={tone} className="tabular-nums" title={title}>
      {children}
    </StatusChip>
  );
}

const when = (iso: string) => format(new Date(iso), "dd.MM.yy HH:mm", { locale: ru });

function EmptyRow({
  columns,
  icon: Icon,
  children,
}: {
  columns: number;
  icon: typeof Bug;
  children: ReactNode;
}) {
  return (
    <TableRow>
      <TableCell colSpan={columns} className="py-8 text-center text-sm text-muted-foreground">
        <Icon className="mx-auto mb-2 h-8 w-8 text-muted-foreground/40" />
        {children}
      </TableCell>
    </TableRow>
  );
}

function PortalSpeedPage() {
  const { tab = "pages", period = "week" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const go = (next: { tab?: Tab; period?: Period }) =>
    void navigate({ search: (s) => ({ ...s, ...next }), replace: true });
  const [device, setDevice] = useState<DeviceClass>("desktop");
  const [pct, setPct] = useState<Percentile>("p75");

  const { data, isPending } = useQuery({
    queryKey: ["portal_telemetry", period],
    queryFn: () =>
      unwrap<TelemetryOverview>(
        supabase.rpc("portal_telemetry_overview", { p_days: periodDays(period) }),
      ),
    meta: { errorMessage: "Не удалось загрузить замеры скорости" },
  });

  const tabsNode = (
    <Tabs value={tab} onValueChange={(v) => go({ tab: v as Tab })} activationMode="manual">
      <TabsList aria-label="Разделы отчёта" indicatorMemoryKey="portal-speed-tabs">
        {TABS.map((t) => (
          <TabsTrigger key={t.value} value={t.value}>
            {t.label}
            {t.value === "errors" && !!data?.errors.length && ` · ${data.errors.length}`}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );

  return (
    <AdminShell title="Скорость и ошибки">
      <div className="space-y-3">
        <TableToolbar tabs={tabsNode}>
          {tab === "pages" && (
            <SegmentedControl<DeviceClass>
              aria-label="Устройство"
              value={device}
              onChange={setDevice}
              options={DEVICES}
            />
          )}
          {tab === "pages" && (
            <SegmentedControl<Percentile>
              aria-label="Какие замеры показывать"
              value={pct}
              onChange={setPct}
              options={PERCENTILES.map((p) => ({ ...p }))}
            />
          )}
          <SegmentedControl<Period>
            aria-label="Период"
            value={period}
            onChange={(p) => go({ period: p })}
            options={PERIODS.map((p) => ({ value: p.value, label: p.label }))}
            className="sm:ml-auto"
          />
        </TableToolbar>

        {tab === "pages" && (
          <PagesTable pages={data?.pages} device={device} pct={pct} loading={isPending} />
        )}
        {tab === "requests" && <RequestsTable requests={data?.requests} loading={isPending} />}
        {tab === "errors" && <ErrorsTable errors={data?.errors} loading={isPending} />}

        <InfoNote variant="help">
          Портал сам замеряет скорость и ловит ошибки в браузерах сотрудников — выборочно, чтобы не
          мешать работе. Замеры хранятся 30 дней на нашем сервере; адресов с номерами, текстов и
          личных данных в них нет.
          {data && ` За период собрано замеров: ${formatNumber(data.events)}.`}
        </InfoNote>
      </div>
    </AdminShell>
  );
}

function PagesTable({
  pages,
  device,
  pct,
  loading,
}: {
  pages: TelemetryOverview["pages"] | undefined;
  device: DeviceClass;
  pct: Percentile;
  loading: boolean;
}) {
  const rows = useMemo(() => pageRows(pages ?? [], device, pct), [pages, device, pct]);
  const sort = useTableSort<PageRow>({
    label: (r) => r.label,
    n: (r) => r.n,
    ...Object.fromEntries(METRICS.map((m) => [m.key, (r: PageRow) => r.values[m.key]])),
  });
  const pg = usePagination(sort.apply(rows), undefined, `${device}:${pct}:${sort.key}`);
  const columns = METRICS.length + 2;
  return (
    <div className="rounded-lg border bg-background">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("label")}>Страница</TableHead>
            <TableHead {...sort.head("n")} tip={TIPS.pageCount}>
              Замеров
            </TableHead>
            {METRICS.map((m) => (
              <TableHead key={m.key} {...sort.head(m.key)} tip={m.tip}>
                {m.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableSkeletonRows columns={columns} />
          ) : rows.length === 0 ? (
            <EmptyRow columns={columns} icon={Hourglass}>
              {device === "phone"
                ? "С телефонов замеров за этот период нет."
                : "Замеров за этот период нет — они появятся, когда сотрудники поработают в портале."}
            </EmptyRow>
          ) : (
            pg.paged.map((r) => (
              <TableRow key={r.route}>
                <TableCell className="max-w-[320px] truncate font-medium" title={r.route}>
                  {r.label}
                </TableCell>
                <TableCell className="tabular-nums text-muted-foreground">
                  {formatNumber(r.n)}
                </TableCell>
                {METRICS.map((m) => (
                  <TableCell key={m.key}>
                    <Rated
                      rating={rateMetric(m.key, r.values[m.key])}
                      title={
                        r.counts[m.key]
                          ? `Замеров: ${formatNumber(r.counts[m.key] ?? 0)}`
                          : undefined
                      }
                    >
                      {formatMetric(m.key, r.values[m.key])}
                    </Rated>
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <DataPagination {...pg} loading={loading} />
    </div>
  );
}

function RequestsTable({
  requests,
  loading,
}: {
  requests: RequestStat[] | undefined;
  loading: boolean;
}) {
  const rows = requests ?? [];
  const sort = useTableSort<RequestStat>({
    name: (r) => requestLabel(r.name).title,
    n: (r) => r.n,
    p50: (r) => r.p50,
    p95: (r) => r.p95,
    slow: (r) => slowShare(r),
    max: (r) => r.max,
  });
  const pg = usePagination(sort.apply(rows), undefined, sort.key);
  const columns = 6;
  return (
    <div className="rounded-lg border bg-background">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("name")}>Запрос к базе</TableHead>
            <TableHead {...sort.head("n")} tip={TIPS.requestCount}>
              Вызовов
            </TableHead>
            <TableHead {...sort.head("p50")} tip={TIPS.requestP50}>
              Обычно
            </TableHead>
            <TableHead {...sort.head("p95")} tip={TIPS.requestP95}>
              Худшие 5 %
            </TableHead>
            <TableHead {...sort.head("slow")} tip={TIPS.requestSlow}>
              Доля медленных
            </TableHead>
            <TableHead {...sort.head("max")} tip={TIPS.requestMax}>
              Самый долгий
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableSkeletonRows columns={columns} />
          ) : rows.length === 0 ? (
            <EmptyRow columns={columns} icon={Hourglass}>
              Замеров запросов за этот период нет.
            </EmptyRow>
          ) : (
            pg.paged.map((r) => {
              const label = requestLabel(r.name);
              const share = slowShare(r);
              return (
                <TableRow key={r.name}>
                  <TableCell className="max-w-[360px] truncate" title={r.name}>
                    <span className="font-medium">{label.title}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{label.kind}</span>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    ≈ {formatNumber(r.n)}
                  </TableCell>
                  <TableCell>
                    <Rated rating={rateRequestMs(r.p50)}>{formatMs(r.p50)}</Rated>
                  </TableCell>
                  <TableCell>
                    <Rated rating={rateRequestMs(r.p95)}>{formatMs(r.p95)}</Rated>
                  </TableCell>
                  <TableCell>
                    <Rated
                      rating={rateSlowShare(share)}
                      title={`Медленных вызовов: ${formatNumber(r.slow)}`}
                    >
                      {formatShare(share)}
                    </Rated>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {formatMs(r.max)}
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
      <DataPagination {...pg} loading={loading} />
    </div>
  );
}

function ErrorsTable({ errors, loading }: { errors: ErrorStat[] | undefined; loading: boolean }) {
  const rows = errors ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const sort = useTableSort<ErrorStat>({
    message: (r) => r.message,
    n: (r) => r.n,
    users: (r) => r.users,
    last_at: (r) => r.last_at,
  });
  const pg = usePagination(sort.apply(rows), undefined, sort.key);
  const open = rows.find((r) => r.message === selected) ?? null;
  const columns = 6;
  return (
    <div className="rounded-lg border bg-background">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("message")}>Ошибка</TableHead>
            <TableHead {...sort.head("n")} tip={TIPS.errorCount}>
              Сколько раз
            </TableHead>
            <TableHead {...sort.head("users")} tip={TIPS.errorUsers}>
              У скольких людей
            </TableHead>
            <TableHead {...sort.head("last_at")}>Последняя</TableHead>
            <TableHead>Версии</TableHead>
            <TableHead>Страницы</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableSkeletonRows columns={columns} />
          ) : rows.length === 0 ? (
            <EmptyRow columns={columns} icon={Bug}>
              Ошибок за этот период нет.
            </EmptyRow>
          ) : (
            pg.paged.map((r) => (
              <TableRow
                key={r.message}
                onClick={() => setSelected(r.message)}
                className="cursor-pointer"
              >
                <TableCell className="max-w-[380px] truncate font-medium" title={r.message}>
                  {r.message}
                </TableCell>
                <TableCell>
                  <Rated rating={r.n >= 20 ? "bad" : r.n >= 5 ? "mid" : null}>
                    {formatNumber(r.n)}
                  </Rated>
                </TableCell>
                <TableCell>
                  <Rated rating={r.users >= 5 ? "bad" : r.users >= 2 ? "mid" : null}>
                    {formatNumber(r.users)}
                  </Rated>
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">
                  {when(r.last_at)}
                </TableCell>
                <TableCell className="max-w-[120px] truncate text-muted-foreground">
                  {r.versions?.join(", ") || "—"}
                </TableCell>
                <TableCell className="max-w-[220px] truncate text-muted-foreground">
                  {r.routes?.map(routeLabel).join(", ") || "—"}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <DataPagination {...pg} loading={loading} />

      <Dialog open={!!open} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="sm:max-w-2xl">
          {open && <ErrorDetails key={open.message} error={open} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ErrorDetails({ error: e }: { error: ErrorStat }) {
  const devices = (e.devices ?? [])
    .map((d) => DEVICES.find((x) => x.value === d)?.label.toLowerCase())
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <DialogHeader>
        <DialogTitle>Ошибка в браузере</DialogTitle>
        <DialogDescription>
          {formatNumber(e.n)} раз · людей: {formatNumber(e.users)} · последняя {when(e.last_at)}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="space-y-4">
          <p className="whitespace-pre-wrap break-words text-sm font-medium">{e.message}</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <dt>Первая</dt>
            <dd>{when(e.first_at)}</dd>
            <dt>Версии портала</dt>
            <dd>{e.versions?.join(", ") || "—"}</dd>
            <dt>Устройства</dt>
            <dd>{devices || "—"}</dd>
            <dt>Страницы</dt>
            <dd className="break-words">{e.routes?.map(routeLabel).join(", ") || "—"}</dd>
          </dl>
          {e.stack ? (
            <div>
              <p className="mb-1 text-xs text-muted-foreground">
                Где в коде (для разработчика) — последний пример:
              </p>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">
                {e.stack}
              </pre>
            </div>
          ) : (
            <InfoNote>Браузер не сообщил, где в коде случилась ошибка.</InfoNote>
          )}
        </div>
      </DialogBody>
    </>
  );
}
