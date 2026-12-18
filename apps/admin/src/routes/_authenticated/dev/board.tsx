import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { AdminShell } from "@/components/admin-shell";
import { DevBoard, DEV_BOARD_KEY } from "@/components/dev/dev-board";
import { useDevDoneMore } from "@/hooks/use-dev-done-more";
import { DevIntro } from "@/components/dev/dev-intro";
import { DevBoardPageSkeleton, DevBoardSkeleton } from "@/components/page-skeletons";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { supabase } from "@/integrations/supabase/client";
import { hasRight } from "@/lib/admin-access";
import { PORTAL_NAME } from "@/lib/brand";
import { devCountLabel, type DevReport } from "@/lib/dev/board";
import { unwrap } from "@/lib/query";
import { InfoNote } from "@/components/ui/form-field";

/**
 * «Разработка» → «Доработки» (решения владельца 2026-12-16, 2026-12-17 —
 * подразделы): доска заявок из «Сообщить об ошибке»
 * (components/dev/dev-board.tsx). Переносит суперадминистратор, фокус-группа
 * видит, что отработано. Счётчик «Новое» — на «Разработке» в рейке и у этого
 * пункта меню (hooks/use-bug-reports.ts). Схема — 2026-12-16_zzz_dev_section.sql.
 */
export const Route = createFileRoute("/_authenticated/dev/board")({
  head: () => ({ meta: [{ title: `Доработки — ${PORTAL_NAME}` }] }),
  pendingComponent: DevBoardPageSkeleton,
  component: DevBoardPage,
});

function DevBoardPage() {
  const access = useAdminAccess();
  const canEdit = hasRight(access, "portal.admin");
  const board = useQuery({
    queryKey: DEV_BOARD_KEY,
    queryFn: () => unwrap<DevReport[]>(supabase.rpc("dev_board")),
    meta: { errorMessage: "Не удалось загрузить заявки на доработки" },
  });
  const first = board.data ?? [];
  // Сделанные копятся все: первые 50 — с доской, дальше — при прокрутке «Готово».
  const doneMore = useDevDoneMore(first.filter((r) => r.status === "done").length);
  const ids = new Set(first.map((r) => r.id));
  const rows = doneMore.rows.length
    ? [...first, ...doneMore.rows.filter((r) => !ids.has(r.id))]
    : first;
  const open = rows.filter((r) => r.status !== "done").length;

  return (
    <AdminShell title="Доработки">
      <div className="space-y-4">
        <DevIntro />
        {canEdit && !board.isPending && (
          <InfoNote variant="help">
            Перетащите карточку в другую колонку или смените статус в окне заявки. Фокус-группа
            видит доску без правки.
          </InfoNote>
        )}
        <section className="space-y-2">
          {!board.isPending && (
            <p className="text-sm text-muted-foreground">Не готово — {devCountLabel(open)}</p>
          )}
          {board.isPending ? (
            <DevBoardSkeleton />
          ) : (
            <DevBoard rows={rows} canEdit={canEdit} doneMore={doneMore} />
          )}
        </section>
      </div>
    </AdminShell>
  );
}
