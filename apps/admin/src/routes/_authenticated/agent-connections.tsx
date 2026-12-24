import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Unlink } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { ConnectionRow } from "@/components/agents/connection-row";
import { useConfirm } from "@/components/confirm-dialog";
import { AgentConnectionsPageSkeleton } from "@/components/page-skeletons";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/components/ui/form-field";
import { StatTile } from "@/components/ui/stat-tile";
import { PORTAL_NAME } from "@/lib/brand";
import { formatNumber } from "@/lib/format";
import {
  type AdminAgentConnection,
  adminAgentsQuery,
  adminRevokeAgentConnection,
  invalidateAgents,
} from "@/lib/mcp/data";
import { agentErrorText } from "@/lib/mcp/view";

/**
 * «Управление» → «Портал» → «ИИ-агенты» (суперадминистратору, MCP.md): какие
 * ИИ-агенты подключены к порталу у всех сотрудников, когда работали, сколько
 * вызовов за неделю; подключение можно отключить. Что агент видит и делает —
 * права самого сотрудника: отдельных прав у агентов нет.
 */
export const Route = createFileRoute("/_authenticated/agent-connections")({
  head: () => ({ meta: [{ title: `ИИ-агенты сотрудников — ${PORTAL_NAME}` }] }),
  pendingComponent: AgentConnectionsPageSkeleton,
  component: AgentConnectionsPage,
});

function AgentConnectionsPage() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const { data, error } = useQuery(adminAgentsQuery);
  const [busy, setBusy] = useState<string | null>(null);

  if (!data && !error) return <AgentConnectionsPageSkeleton />;
  const rows = data?.connections ?? [];
  const active = rows.filter((c) => c.active);

  const revoke = async (c: AdminAgentConnection) => {
    const ok = await confirm({
      title: `Отключить «${c.name}»?`,
      description: `Агент сотрудника ${c.user_name} сразу потеряет доступ к порталу. Сотрудник сможет подключить его заново.`,
      confirmLabel: "Отключить",
    });
    if (!ok) return;
    setBusy(c.id);
    try {
      await adminRevokeAgentConnection(c.id);
      toast.success("Подключение отключено");
    } catch (e) {
      toast.error(agentErrorText(e));
    } finally {
      await invalidateAgents(qc);
      setBusy(null);
    }
  };

  return (
    <AdminShell title="ИИ-агенты сотрудников">
      <div className="mx-auto max-w-3xl space-y-4">
        {error && !data ? (
          <InfoNote variant="warning">{agentErrorText(error)}</InfoNote>
        ) : (
          <>
            <div className="stat-grid">
              <StatTile label="Работающих подключений" value={formatNumber(active.length)} />
              <StatTile
                label="Сотрудников с агентами"
                value={formatNumber(new Set(active.map((c) => c.user_id)).size)}
              />
              <StatTile label="Вызовов за 7 дней" value={formatNumber(data?.calls_7d ?? 0)} />
              <StatTile
                label="Отказов за 7 дней"
                value={formatNumber(data?.errors_7d ?? 0)}
                tone={(data?.errors_7d ?? 0) > 0 ? "warning" : "default"}
              />
            </div>
            {rows.length === 0 ? (
              <div className="rounded-lg border bg-background p-6 text-center text-sm text-muted-foreground sm:p-8">
                Пока никто не подключил ИИ-агента.
              </div>
            ) : (
              <ul className="divide-y rounded-lg border bg-background">
                {rows.map((c) => (
                  <ConnectionRow
                    key={c.id}
                    connection={c}
                    owner={
                      <div className="flex flex-wrap items-center gap-x-2 text-sm">
                        <PersonChip userId={c.user_id} name={c.user_name} avatar={c.avatar_url} />
                        <span className="text-muted-foreground">
                          вызовов за 7 дней: {formatNumber(c.calls_7d)}
                        </span>
                      </div>
                    }
                    actions={
                      c.active ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy === c.id}
                          onClick={() => void revoke(c)}
                        >
                          <Unlink /> Отключить
                        </Button>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {confirmDialog}
    </AdminShell>
  );
}
