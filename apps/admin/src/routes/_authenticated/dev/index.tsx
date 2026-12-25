import { createFileRoute } from "@tanstack/react-router";

import { AdminShell } from "@/components/admin-shell";
import { DevIntro } from "@/components/dev/dev-intro";
import { DevTests } from "@/components/dev/dev-tests";
import { DevTestsPageSkeleton } from "@/components/page-skeletons";
import { PORTAL_NAME } from "@/lib/brand";
import { useDevTests } from "@/lib/dev/tests-data";

type Search = { plan?: string; comment?: string };

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/**
 * «Разработка» → «Что тестировать» (решения владельца 2026-12-16, 2026-12-17 —
 * подразделы) — раздел фокус-групп: жёлтая плашка (пояснение и кто в
 * фокус-группе, components/dev/dev-intro.tsx), ниже — чек-листы
 * (components/dev/dev-tests.tsx). Второй подраздел — «Доработки»
 * (dev/board.tsx). `?plan=…&comment=…` — комментарий из уведомления. Открыт по праву `preview.dev` (lib/nav-sections.ts).
 */
export const Route = createFileRoute("/_authenticated/dev/")({
  head: () => ({ meta: [{ title: `Что тестировать — ${PORTAL_NAME}` }] }),
  validateSearch: (raw: Record<string, unknown>): Search => {
    const plan = text(raw.plan);
    const comment = text(raw.comment);
    return { ...(plan ? { plan } : {}), ...(comment ? { comment } : {}) };
  },
  pendingComponent: DevTestsPageSkeleton,
  component: DevTestsPage,
});

function DevTestsPage() {
  const tests = useDevTests();
  const focus = Route.useSearch();
  return (
    <AdminShell title="Что тестировать">
      <div className="space-y-4">
        <DevIntro />
        <DevTests plans={tests.data ?? []} pending={tests.isPending} focus={focus} />
      </div>
    </AdminShell>
  );
}
