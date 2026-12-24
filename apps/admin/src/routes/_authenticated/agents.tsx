import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, SlidersHorizontal, Unlink } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { CallsLog } from "@/components/agents/calls-log";
import { ConnectGuide } from "@/components/agents/connect-guide";
import { ConnectionRow } from "@/components/agents/connection-row";
import { ConnectionSettings } from "@/components/agents/connection-settings";
import { KeyDialog } from "@/components/agents/key-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { AgentsPageSkeleton } from "@/components/page-skeletons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { InfoNote } from "@/components/ui/form-field";
import { PORTAL_NAME } from "@/lib/brand";
import { getAgentsInfo } from "@/lib/mcp/agents.functions";
import {
  type AgentConnection,
  agentConnectionsQuery,
  invalidateAgents,
  revokeAgentConnection,
} from "@/lib/mcp/data";
import { agentErrorText } from "@/lib/mcp/view";

/**
 * «ИИ-агенты» (MCP.md): сотрудник подключает к порталу своих ИИ-агентов —
 * Claude, ChatGPT, Claude Code, Cursor — по протоколу MCP. Агент работает от
 * его имени: видит и делает то же, что он, в выбранных разделах. Здесь — как
 * подключить, свои подключения (разделы, режим, отключить), ключи доступа и
 * журнал действий агентов.
 */
export const Route = createFileRoute("/_authenticated/agents")({
  head: () => ({ meta: [{ title: `ИИ-агенты — ${PORTAL_NAME}` }] }),
  pendingComponent: AgentsPageSkeleton,
  component: AgentsPage,
});

type Opened = { kind: "key" } | { kind: "settings"; id: string };

function AgentsPage() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const info = useQuery({
    queryKey: ["mcp", "info"],
    queryFn: () => getAgentsInfo(),
    staleTime: 60_000,
    meta: { errorMessage: "Не удалось загрузить настройки ИИ-агентов" },
  });
  const connections = useQuery(agentConnectionsQuery);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!info.data && !info.error) return <AgentsPageSkeleton />;
  const data = info.data;
  const ready = !!data?.configured && !!data.allowed;
  const rows = connections.data ?? [];
  const current =
    opened?.kind === "settings" ? (rows.find((c) => c.id === opened.id) ?? null) : null;

  const revoke = async (c: AgentConnection) => {
    const ok = await confirm({
      title: `Отключить «${c.name}»?`,
      description:
        c.kind === "key"
          ? "Ключ перестанет работать сразу. Вернуть его нельзя — понадобится новый ключ."
          : "Агент сразу потеряет доступ к порталу. Подключить его заново можно в любой момент.",
      confirmLabel: "Отключить",
    });
    if (!ok) return;
    setBusy(c.id);
    try {
      await revokeAgentConnection(c.id);
      toast.success("Подключение отключено");
    } catch (e) {
      toast.error(agentErrorText(e));
    } finally {
      await invalidateAgents(qc);
      setBusy(null);
    }
  };

  return (
    <AdminShell
      title="ИИ-агенты"
      actions={
        ready ? (
          <Button onClick={() => setOpened({ kind: "key" })}>
            <KeyRound /> Создать ключ
          </Button>
        ) : undefined
      }
    >
      <div className="mx-auto max-w-3xl space-y-4">
        {!data ? (
          <InfoNote variant="warning">Не удалось загрузить настройки. Обновите страницу.</InfoNote>
        ) : !data.allowed ? (
          <div className="rounded-xl border bg-background p-6 text-center text-sm text-muted-foreground sm:p-8">
            Подключать ИИ-агентов могут сотрудники управляющей компании и те, кому это право выдано
            в ролях. Обратитесь к администратору портала.
          </div>
        ) : !data.configured ? (
          <InfoNote variant="warning">
            Подключение ИИ-агентов ещё не настроено на сервере портала. Сообщите администратору
            портала.
          </InfoNote>
        ) : (
          <>
            <ConnectGuide serverUrl={data.serverUrl} />
            <section className="space-y-3 rounded-xl border bg-background p-4 sm:p-6">
              <div className="space-y-1">
                <h2 className="text-base font-semibold">Мои подключения</h2>
                <p className="text-sm text-muted-foreground">
                  Агент работает от вашего имени: видит и делает то же, что вы, в выбранных
                  разделах.
                </p>
              </div>
              {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {connections.isPending ? "Загрузка…" : "Пока ни одного агента не подключено."}
                </p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {rows.map((c) => (
                    <ConnectionRow
                      key={c.id}
                      connection={c}
                      actions={
                        c.active ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy === c.id}
                              onClick={() => setOpened({ kind: "settings", id: c.id })}
                            >
                              <SlidersHorizontal /> Настроить
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy === c.id}
                              onClick={() => void revoke(c)}
                            >
                              <Unlink /> Отключить
                            </Button>
                          </>
                        ) : undefined
                      }
                    />
                  ))}
                </ul>
              )}
            </section>
            <CallsLog />
          </>
        )}
      </div>
      <Dialog open={!!opened} onOpenChange={(o) => !o && setOpened(null)}>
        <DialogContent className="max-w-lg">
          {opened?.kind === "key" && data ? (
            <KeyDialog
              open={data.openSections}
              serverUrl={data.serverUrl}
              onDone={() => setOpened(null)}
            />
          ) : current && data ? (
            <ConnectionSettings
              key={current.id}
              connection={current}
              open={data.openSections}
              onDone={() => setOpened(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </AdminShell>
  );
}
