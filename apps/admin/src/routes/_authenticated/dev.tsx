import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";

import { AdminShell } from "@/components/admin-shell";
import { CodeSquare } from "@/components/nav-icons";
import { DevBoard, DEV_BOARD_KEY } from "@/components/dev/dev-board";
import { DevTests } from "@/components/dev/dev-tests";
import { DevBoardSkeleton, DevPageSkeleton } from "@/components/page-skeletons";
import { PersonChip } from "@/components/people/person-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { supabase } from "@/integrations/supabase/client";
import { hasRight } from "@/lib/admin-access";
import { PORTAL_NAME } from "@/lib/brand";
import { devCountLabel, type DevReport } from "@/lib/dev/board";
import { useDevTests } from "@/lib/dev/tests-data";
import { unwrap } from "@/lib/query";

/**
 * «Разработка» (решение владельца 2026-12-16) — раздел фокус-групп: сверху
 * жёлтая плашка (пояснение и кто в фокус-группе), ниже — «Что тестировать»
 * (чек-листы, components/dev/dev-tests.tsx), затем «Доработки» — доска заявок
 * из «Сообщить об ошибке» (components/dev/dev-board.tsx). Открыт по праву
 * `preview.dev` (lib/nav-sections.ts); доску переносит суперадминистратор,
 * фокус-группа видит, что отработано. Счётчик «Новое» — на «Разработке» в
 * рейке (hooks/use-bug-reports.ts). Схема — 2026-12-16_zzz_dev_section.sql.
 */
export const Route = createFileRoute("/_authenticated/dev")({
  head: () => ({ meta: [{ title: `Разработка — ${PORTAL_NAME}` }] }),
  pendingComponent: DevPageSkeleton,
  component: DevPage,
});

type FocusMember = { user_id: string; full_name: string | null };

function DevPage() {
  const access = useAdminAccess();
  const canEdit = hasRight(access, "portal.admin");
  const board = useQuery({
    queryKey: DEV_BOARD_KEY,
    queryFn: () => unwrap<DevReport[]>(supabase.rpc("dev_board")),
    meta: { errorMessage: "Не удалось загрузить заявки на доработки" },
  });
  const group = useQuery({
    queryKey: ["portal_bug_reports", "focus-group"],
    queryFn: () => unwrap<FocusMember[]>(supabase.rpc("dev_focus_group")),
    staleTime: 5 * 60_000,
    meta: { errorMessage: "Не удалось загрузить фокус-группу" },
  });
  const tests = useDevTests();
  const plans = tests.data ?? [];
  const rows = board.data ?? [];
  const members = group.data ?? [];
  const open = rows.filter((r) => r.status !== "done").length;

  return (
    <AdminShell title="Разработка">
      <div className="space-y-4">
        <div className="space-y-3 rounded-lg border border-yellow-300 bg-yellow-50 p-3 text-sm text-yellow-950 dark:border-yellow-400/30 dark:bg-yellow-400/10 dark:text-yellow-100">
          <div className="flex items-start gap-3">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-yellow-300 text-yellow-950">
              <CodeSquare className="size-4" />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="font-semibold">Это раздел фокус-группы</p>
              <p>
                В «Что тестировать» — чек-листы: отмечайте, что проверили, и в конце нажмите
                «Закончить тестирование». В «Доработках» — всё, что прислали кнопкой «Сообщить об
                ошибке»: заявка проходит путь «Новое» → «В работе» → «Проверка» → «Готово». Красная
                цифра на «Разработке» в меню — новые заявки, которые ещё не взяли в работу.
              </p>
            </div>
          </div>

          <section className="space-y-2 border-t border-yellow-300/70 pt-3 dark:border-yellow-400/20">
            <h2 className="flex items-center gap-2 font-semibold">
              <Users className="size-4" />
              Фокус-группа
              {!group.isPending && <span className="font-normal opacity-70">{members.length}</span>}
            </h2>
            {group.isPending ? (
              <div className="flex flex-wrap gap-2">
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="h-7 w-36 rounded-full" />
                ))}
              </div>
            ) : members.length === 0 ? (
              <p className="opacity-80">
                В фокус-группе пока никого: отметьте право «Разработка» в блоке «Тестовые разделы» у
                нужных ролей («Управление» → «Роли»).
              </p>
            ) : (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {members.map((m) => (
                  <PersonChip key={m.user_id} userId={m.user_id} />
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Что тестировать</h2>
          <DevTests plans={plans} pending={tests.isPending} />
        </section>

        <section className="space-y-2">
          <h2 className="flex items-baseline gap-2 text-sm font-semibold">
            Доработки
            {!board.isPending && (
              <span className="font-normal text-muted-foreground">
                не готово — {devCountLabel(open)}
              </span>
            )}
          </h2>
          {board.isPending ? <DevBoardSkeleton /> : <DevBoard rows={rows} canEdit={canEdit} />}
          {canEdit && !board.isPending && (
            <p className="text-xs text-muted-foreground">
              Перетащите карточку в другую колонку или смените статус в окне заявки. Фокус-группа
              видит доску без правки.
            </p>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
