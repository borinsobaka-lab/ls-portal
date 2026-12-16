import { createFileRoute } from "@tanstack/react-router";

import { CalendarIntegrationPage } from "@/components/calendar/integration-page";
import { CalendarIntegrationPageSkeleton } from "@/components/page-skeletons";
import { PORTAL_NAME } from "@/lib/brand";

/**
 * «Календарь» → «Интеграция»: Google Календарь человека — подключить,
 * направления (из Google в портал, из портала в Google) и что переносить.
 * `?google=ok|denied|expired|no_token|failed` — итог входа Google
 * (routes/api/calendar/google/callback.ts).
 */
export const Route = createFileRoute("/_authenticated/calendar/integration")({
  head: () => ({ meta: [{ title: `Интеграция календаря — ${PORTAL_NAME}` }] }),
  validateSearch: (raw: Record<string, unknown>): { google?: string } =>
    typeof raw.google === "string" && /^[a-z_]{1,20}$/.test(raw.google)
      ? { google: raw.google }
      : {},
  pendingComponent: CalendarIntegrationPageSkeleton,
  component: IntegrationRoute,
});

function IntegrationRoute() {
  const { google } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CalendarIntegrationPage
      result={google ?? null}
      clearResult={() => void navigate({ search: {}, replace: true })}
    />
  );
}
