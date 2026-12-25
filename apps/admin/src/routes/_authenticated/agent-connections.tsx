import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AdminShell } from "@/components/admin-shell";
import { AgentsStats } from "@/components/agents/agents-stats";
import { MyAgents } from "@/components/agents/my-agents";
import { AgentConnectionsPageSkeleton } from "@/components/page-skeletons";
import { TableToolbar } from "@/components/table-toolbar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { hasRight } from "@/lib/admin-access";
import { PORTAL_NAME } from "@/lib/brand";

type Tab = "stats" | "mine";

/**
 * «Управление» → «Портал» → «ИИ-агенты» (MCP.md; решение владельца
 * 2026-12-25): «Статистика» — подключения всех сотрудников, только
 * суперадминистратору; «Мои подключённые» — свои агенты, всем, кому можно их
 * подключать. У кого открыта одна вкладка, видит её без переключателя.
 */
export const Route = createFileRoute("/_authenticated/agent-connections")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
    tab: search.tab === "stats" || search.tab === "mine" ? search.tab : undefined,
  }),
  head: () => ({ meta: [{ title: `ИИ-агенты — ${PORTAL_NAME}` }] }),
  pendingComponent: AgentConnectionsPageSkeleton,
  component: AgentConnectionsPage,
});

function AgentConnectionsPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canStats = hasRight(useAdminAccess(), "portal.admin");
  const tab: Tab = canStats ? (search.tab ?? "stats") : "mine";

  return (
    <AdminShell title="ИИ-агенты">
      <div className="mx-auto max-w-3xl space-y-4">
        {canStats && (
          <TableToolbar
            tabs={
              <Tabs
                value={tab}
                onValueChange={(v) => void navigate({ search: { tab: v as Tab }, replace: true })}
                activationMode="manual"
              >
                <TabsList aria-label="ИИ-агенты" indicatorMemoryKey="agents-tabs">
                  <TabsTrigger value="stats">Статистика</TabsTrigger>
                  <TabsTrigger value="mine">Мои подключённые</TabsTrigger>
                </TabsList>
              </Tabs>
            }
          />
        )}
        {tab === "stats" ? <AgentsStats /> : <MyAgents />}
      </div>
    </AdminShell>
  );
}
