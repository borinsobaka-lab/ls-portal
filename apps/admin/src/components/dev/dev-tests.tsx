/**
 * «Разработка» → «Что тестировать» (решение владельца 2026-12-16): чек-листы
 * фокус-группы. Пункт — что посмотреть и о чём подумать (удобство, а не
 * каждая кнопка — решение владельца 2026-12-17); отметки свои
 * у каждого, «Закончить тестирование» — когда отмечено всё. У чек-листа —
 * кто протестировал и кто ещё тестирует. Логика — lib/dev/tests.ts, схема —
 * db/migrations/2026-12-16_zzzzzz_dev_test_plans.sql.
 */
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { Bug, CheckCircle2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { DevTestsSkeleton } from "@/components/page-skeletons";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoNote } from "@/components/ui/form-field";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { supabase } from "@/integrations/supabase/client";
import {
  canFinish,
  detailLines,
  DEV_TESTS_KEY,
  devTestErrorText,
  planProgress,
  splitPeople,
  withChecked,
  withFinished,
  type DevTestPerson,
  type DevTestPlan,
} from "@/lib/dev/tests";
import { cn } from "@/lib/utils";

const when = (iso: string) => format(new Date(iso), "d MMMM, HH:mm", { locale: ru });

/** Отметки и окончание: сразу на экране, сбой — назад. */
function useDevTestActions() {
  const queryClient = useQueryClient();
  const me = useStaffProfile().data?.id ?? null;

  const run = async (
    apply: (plans: DevTestPlan[]) => DevTestPlan[],
    call: () => PromiseLike<{ error: { message: string } | null }>,
  ) => {
    const before = queryClient.getQueryData<DevTestPlan[]>(DEV_TESTS_KEY);
    if (before) queryClient.setQueryData(DEV_TESTS_KEY, apply(before));
    const { error } = await call();
    if (error) {
      if (before) queryClient.setQueryData(DEV_TESTS_KEY, before);
      toast.error(devTestErrorText(error.message));
    }
    void queryClient.invalidateQueries({ queryKey: DEV_TESTS_KEY });
    return !error;
  };

  return {
    check: (itemId: string, checked: boolean) =>
      run(
        (p) => withChecked(p, itemId, checked, me),
        () => supabase.rpc("dev_test_check", { p_item: itemId, p_checked: checked }),
      ),
    finish: (planId: string, finished: boolean) =>
      run(
        (p) => withFinished(p, planId, finished ? new Date().toISOString() : null, me),
        () => supabase.rpc("dev_test_finish", { p_plan: planId, p_finished: finished }),
      ),
  };
}

export function DevTests({ plans, pending }: { plans: DevTestPlan[]; pending: boolean }) {
  const actions = useDevTestActions();
  if (pending) return <DevTestsSkeleton />;
  if (plans.length === 0)
    return (
      <InfoNote variant="empty">
        Сейчас тестировать нечего — новые чек-листы появятся здесь.
      </InfoNote>
    );
  return (
    <div className="space-y-3">
      {plans.map((plan) => (
        <DevTestCard
          key={plan.id}
          plan={plan}
          onCheck={(id, v) => void actions.check(id, v)}
          onFinish={(v) => {
            void actions.finish(plan.id, v).then((ok) => {
              if (ok && v) toast.success(`Спасибо! Тестирование «${plan.title}» закончено`);
            });
          }}
        />
      ))}
    </div>
  );
}

function DevTestCard({
  plan,
  onCheck,
  onFinish,
}: {
  plan: DevTestPlan;
  onCheck: (itemId: string, checked: boolean) => void;
  onFinish: (finished: boolean) => void;
}) {
  const { done, total } = planProgress(plan);
  const finished = !!plan.finished_at;
  const people = splitPeople(plan);
  const ready = canFinish(plan);

  return (
    <section
      aria-label={`Что тестировать: ${plan.title}`}
      className="space-y-4 rounded-lg border bg-background p-4 shadow-xs"
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-base font-semibold">{plan.title}</h3>
          <span className="text-sm text-muted-foreground tabular-nums">
            Отмечено {done} из {total}
          </span>
          {finished && (
            <span className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-4" />
              Вы протестировали
            </span>
          )}
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className={cn(
              "h-full rounded-full transition-[width]",
              done === total ? "bg-emerald-500" : "bg-brand",
            )}
            style={{ width: `${total ? (done / total) * 100 : 0}%` }}
          />
        </div>
        {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}
      </header>

      <ul className="divide-y rounded-md border">
        {plan.items.map((item) => {
          const lines = detailLines(item.details);
          return (
            <li key={item.id}>
              <label
                className={cn(
                  "flex gap-3 p-3 transition-colors",
                  finished ? "cursor-default" : "cursor-pointer hover:bg-muted/40",
                )}
              >
                <Checkbox
                  className="mt-0.5"
                  checked={item.checked}
                  disabled={finished}
                  onCheckedChange={(v) => onCheck(item.id, v === true)}
                />
                <span className="min-w-0 space-y-1">
                  <span
                    className={cn(
                      "block text-sm font-medium",
                      item.checked && "text-muted-foreground line-through decoration-1",
                    )}
                  >
                    {item.title}
                  </span>
                  {lines.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-sm text-muted-foreground marker:text-muted-foreground/60">
                      {lines.map((l, i) => (
                        <li key={i}>{l}</li>
                      ))}
                    </ul>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        {finished ? (
          <>
            <span className="text-sm text-muted-foreground">
              Вы закончили тестирование {when(plan.finished_at!)}
            </span>
            <Button variant="outline" onClick={() => onFinish(false)}>
              <RotateCcw />
              Вернуться к тестированию
            </Button>
          </>
        ) : (
          <>
            <Button disabled={!ready} onClick={() => onFinish(true)}>
              <CheckCircle2 />
              Закончить тестирование
            </Button>
            {!ready && (
              <span className="text-xs text-muted-foreground">
                Станет доступна, когда отметите все пункты
              </span>
            )}
          </>
        )}
      </div>

      <InfoNote variant="warning" className="flex items-start gap-2 text-sm">
        <Bug className="mt-0.5 size-4 shrink-0" />
        <span>
          Главное — ваши впечатления: что удобно, что неудобно или непонятно, чего не хватает.
          Пишите их через «Сообщить об ошибке» (кнопка с жучком в правом нижнем углу любого раздела,
          в «Чатах» — в шапке), ошибки — тоже туда, со скриншотом. Всё попадёт в «Доработки» ниже.
        </span>
      </InfoNote>

      <div className="grid gap-3 sm:grid-cols-2">
        <PeopleList title="Протестировали" people={people.finished} empty="Пока никто" />
        <PeopleList
          title="Ещё тестируют"
          people={people.testing}
          empty="Все закончили"
          total={total}
        />
      </div>
    </section>
  );
}

function PeopleList({
  title,
  people,
  empty,
  total,
}: {
  title: string;
  people: DevTestPerson[];
  empty: string;
  /** Есть — у человека прогресс «N из M». */
  total?: number;
}) {
  return (
    <div className="space-y-2">
      <h4 className="flex items-baseline gap-2 text-sm font-semibold">
        {title}
        <span className="font-normal text-muted-foreground tabular-nums">{people.length}</span>
      </h4>
      {people.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-1.5">
          {people.map((p) => (
            <li key={p.user_id} className="flex min-w-0 items-center justify-between gap-2">
              <PersonChip userId={p.user_id} className="text-sm" />
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {total === undefined
                  ? p.finished_at && when(p.finished_at)
                  : p.checked === 0
                    ? "не начинал(а)"
                    : `${p.checked} из ${total}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
