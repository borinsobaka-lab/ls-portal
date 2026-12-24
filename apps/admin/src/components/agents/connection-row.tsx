import type { ReactNode } from "react";
import { KeyRound, Plug } from "lucide-react";

import { StatusChip } from "@/components/ui/status-chip";
import { formatDateTime } from "@/lib/format";
import type { AgentConnection } from "@/lib/mcp/data";
import { MCP_SECTION_LABEL } from "@/lib/mcp/sections";
import { CONNECTION_STATE_LABEL, connectionState, modeLabel } from "@/lib/mcp/view";

/**
 * Подключение агента в списке: что это, работает ли, что ему открыто, когда
 * им пользовались. Кнопки — справа (`actions`), подпись владельца — у
 * администратора (`owner`).
 */
export function ConnectionRow({
  connection: c,
  owner,
  actions,
}: {
  connection: AgentConnection;
  owner?: ReactNode;
  actions?: ReactNode;
}) {
  const state = connectionState(c, new Date());
  const Icon = c.kind === "key" ? KeyRound : Plug;
  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:p-4">
      <Icon aria-hidden className="mt-0.5 hidden size-5 shrink-0 text-muted-foreground sm:block" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium break-words">{c.name}</span>
          <StatusChip size="sm" tone={state === "active" ? "positive" : "neutral"}>
            {CONNECTION_STATE_LABEL[state]}
          </StatusChip>
          <StatusChip size="sm" tone={c.can_write ? "warning" : "info"}>
            {modeLabel(c.can_write)}
          </StatusChip>
          {c.compact && (
            <StatusChip size="sm" tone="neutral">
              Инструменты по запросу
            </StatusChip>
          )}
        </div>
        {owner}
        <p className="text-sm text-muted-foreground">
          {c.kind === "key" ? "Ключ доступа" : "Приложение"}
          {c.redirect_host ? ` · ${c.redirect_host}` : ""}
          {" · "}
          {c.sections.map((s) => MCP_SECTION_LABEL[s] ?? s).join(", ")}
        </p>
        <p className="text-sm text-muted-foreground">
          Подключён {formatDateTime(c.created_at)}
          {" · "}
          {c.last_used_at
            ? `работал ${formatDateTime(c.last_used_at)}, вызовов: ${c.calls_count}`
            : "ещё не работал"}
          {c.expires_at && state !== "off" ? ` · действует до ${formatDateTime(c.expires_at)}` : ""}
        </p>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </li>
  );
}
