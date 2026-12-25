import { createFileRoute } from "@tanstack/react-router";

import { CalendarIntegrationPage } from "@/components/calendar/integration-page";
import { CalendarIntegrationPageSkeleton } from "@/components/page-skeletons";
import { PORTAL_NAME } from "@/lib/brand";

/**
 * «Календарь» → «Интеграция»: Google Календарь, Zoom и Телемост человека — подключить,
 * направления (из Google в портал, из портала в Google) и что переносить.
 * `?google=ok|denied|expired|no_token|failed` — итог входа Google
 * (routes/api/calendar/google/callback.ts), `?zoom=…` и
 * `?telemost=…` — входа Zoom и Телемоста.
 */
const isResult = (v: unknown): v is string => typeof v === "string" && /^[a-z_]{1,20}$/.test(v);

export const Route = createFileRoute("/_authenticated/calendar/integration")({
  head: () => ({ meta: [{ title: `Интеграция календаря — ${PORTAL_NAME}` }] }),
  validateSearch: (
    raw: Record<string, unknown>,
  ): { google?: string; zoom?: string; telemost?: string } => ({
    ...(isResult(raw.google) ? { google: raw.google } : {}),
    ...(isResult(raw.zoom) ? { zoom: raw.zoom } : {}),
    ...(isResult(raw.telemost) ? { telemost: raw.telemost } : {}),
  }),
  pendingComponent: CalendarIntegrationPageSkeleton,
  component: IntegrationRoute,
});

function IntegrationRoute() {
  const { google, zoom, telemost } = Route.useSearch();
  const navigate = Route.useNavigate();
  const callResult = zoom
    ? ({ provider: "zoom", result: zoom } as const)
    : telemost
      ? ({ provider: "telemost", result: telemost } as const)
      : null;
  return (
    <CalendarIntegrationPage
      result={google ?? null}
      callResult={callResult}
      clearResult={() => void navigate({ search: {}, replace: true })}
    />
  );
}
