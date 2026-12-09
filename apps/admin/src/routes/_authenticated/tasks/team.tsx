import { createFileRoute } from "@tanstack/react-router";

import { TasksTeamPageSkeleton } from "@/components/page-skeletons";
import { TeamPage, type TeamSearch } from "@/components/tasks/team-page";
import { PORTAL_NAME } from "@/lib/brand";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNIT_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|none)$/;

/** «Задачи» → «Подчинённые»: отчёт руководителя, состояние — в адресе. */
export const Route = createFileRoute("/_authenticated/tasks/team")({
  head: () => ({ meta: [{ title: `Подчинённые — ${PORTAL_NAME}` }] }),
  validateSearch: (raw: Record<string, unknown>): TeamSearch => {
    const s: TeamSearch = {};
    const str = (k: string) =>
      typeof raw[k] === "string" ? (raw[k] as string) : String(raw[k] ?? "");
    const p = str("p");
    if (p === "7" || p === "90" || p === "range") s.p = p;
    if (s.p === "range") {
      if (DAY_RE.test(str("from"))) s.from = str("from");
      if (DAY_RE.test(str("to"))) s.to = str("to");
    }
    if (UNIT_RE.test(str("unit"))) s.unit = str("unit");
    if (raw.all === true || raw.all === "1" || raw.all === 1) s.all = true;
    if (raw.by === "units") s.by = "units";
    return s;
  },
  pendingComponent: TasksTeamPageSkeleton,
  component: TeamRoute,
});

function TeamRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <TeamPage search={search} onSearch={(s) => void navigate({ search: s, replace: true })} />;
}
