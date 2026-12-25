import { createFileRoute, redirect } from "@tanstack/react-router";

import { AgentConnectionsPageSkeleton } from "@/components/page-skeletons";

/**
 * Прежний адрес «ИИ-агентов» (решение владельца 2026-12-25: не в
 * «Уведомлениях», а вкладкой в «Управлении» → «ИИ-агенты»). На него ведут
 * уведомления «К вашему аккаунту подключён ИИ-агент» и закладки.
 */
export const Route = createFileRoute("/_authenticated/agents")({
  pendingComponent: AgentConnectionsPageSkeleton,
  beforeLoad: () => {
    throw redirect({ to: "/agent-connections", search: { tab: "mine" }, replace: true });
  },
});
