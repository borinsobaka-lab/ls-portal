/**
 * «Разработка» → «Что тестировать» (решение владельца 2026-12-16): чек-листы
 * фокус-группы. Пункт — что посмотреть и о чём подумать (удобство, а не
 * каждая кнопка — решение владельца 2026-12-17); отметки свои
 * у каждого, «Закончить тестирование» — когда отмечено всё. У чек-листа —
 * кто протестировал и кто ещё тестирует. Чек-лист сворачивается (решение
 * владельца 2026-12-17): свёрнутый — название, мой прогресс и люди коротко,
 * раскрытые помнятся на устройстве; внизу карточки — кнопка «Развернуть» /
 * «Свернуть» (решение владельца 2026-12-23: стрелки у названия не хватало).
 * На десктопе карточки по две в ряд, под каждой — комментарии (решения
 * владельца 2026-12-25, dev-test-comments.tsx). Логика — lib/dev/tests.ts, схема —
 * db/migrations/2026-12-16_zzzzzz_dev_test_plans.sql.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { Bug, CheckCircle2, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { DevTestComments } from "@/components/dev/dev-test-comments";
import { DevTestsSkeleton } from "@/components/page-skeletons";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InfoNote } from "@/components/ui/form-field";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { supabase } from "@/integrations/supabase/client";
import {
  canFinish,
  detailLines,
  DEV_TESTS_KEY,
  devTestErrorText,
  personProgressText,
  planProgress,
  splitPeople,
  toggleOpenPlan,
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

const OPEN_KEY = "dev_tests_open";

/** Раскрытые чек-листы — на этом устройстве (по умолчанию все свёрнуты). */
function useOpenPlans() {
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => {
    try {
      const raw = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? "[]");
      if (Array.isArray(raw)) setOpen(raw.filter((v): v is string => typeof v === "string"));
    } catch {
      /* испорченная запись — все свёрнуты */
    }
  }, []);
  const set = (id: string, value: boolean) =>
    setOpen((prev) => {
      const next = toggleOpenPlan(prev, id, value);
      try {
        window.localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* хранилище недоступно — помним до перезагрузки */
      }
      return next;
    });
  return { isOpen: (id: string) => open.includes(id), set };
}

export function DevTests({
  plans,
  pending,
  focus,
}: {
  plans: DevTestPlan[];
  pending: boolean;
  /** Чек-лист и комментарий из уведомления. */
  focus?: { plan?: string; comment?: string };
}) {
  const actions = useDevTestActions();
  const openPlans = useOpenPlans();
  if (pending) return <DevTestsSkeleton />;
  if (plans.length === 0)
    return (
      <InfoNote variant="empty">
        Сейчас тестировать нечего — новые чек-листы появятся здесь.
      </InfoNote>
    );
  return (
    <div className="@container/tests">
      <div className="grid grid-cols-1 items-start gap-3 @3xl/tests:grid-cols-2">
        {plans.map((plan) => (
          <DevTestCard
            key={plan.id}
            plan={plan}
            focusComment={focus?.plan === plan.id ? focus.comment : undefined}
            open={openPlans.isOpen(plan.id)}
            onOpenChange={(v) => openPlans.set(plan.id, v)}
            onCheck={(id, v) => void actions.check(id, v)}
            onFinish={(v) => {
              void actions.finish(plan.id, v).then((ok) => {
                if (ok && v) toast.success(`Спасибо! Тестирование «${plan.title}» закончено`);
              });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function DevTestCard({
  plan,
  focusComment,
  open,
  onOpenChange,
  onCheck,
  onFinish,
}: {
  plan: DevTestPlan;
  focusComment?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCheck: (itemId: string, checked: boolean) => void;
  onFinish: (finished: boolean) => void;
}) {
  const { done, total } = planProgress(plan);
  const finished = !!plan.finished_at;
  const people = splitPeople(plan);
  const ready = canFinish(plan);
  const cardRef = useRef<HTMLElement>(null);

  // Свернули снизу длинного списка — начало карточки могло остаться выше экрана.
  const toggle = () => {
    onOpenChange(!open);
    if (open) requestAnimationFrame(() => cardRef.current?.scrollIntoView({ block: "nearest" }));
  };

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} asChild>
      <section
        ref={cardRef}
        aria-label={`Что тестировать: ${plan.title}`}
        className="@container/plan min-w-0 scroll-mt-36 rounded-lg border bg-background shadow-xs sm:scroll-mt-28"
      >
        <CollapsibleTrigger className="group/plan flex w-full cursor-pointer items-start gap-3 rounded-lg p-4 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronDown className="mt-0.5 size-5 shrink-0 text-muted-foreground transition-transform group-data-[state=closed]/plan:-rotate-90" />
          <span className="min-w-0 flex-1 space-y-2">
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-base font-semibold">{plan.title}</span>
              <span className="text-sm text-muted-foreground tabular-nums">
                Отмечено {done} из {total}
              </span>
              {finished && (
                <span className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="size-4" />
                  Вы протестировали
                </span>
              )}
            </span>
            <span className="block h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span
                className={cn(
                  "block h-full rounded-full transition-[width]",
                  done === total ? "bg-emerald-500" : "bg-brand",
                )}
                style={{ width: `${total ? (done / total) * 100 : 0}%` }}
              />
            </span>
          </span>
        </CollapsibleTrigger>

        {!open && (
          <div className="grid gap-3 px-4 pb-4 @lg/plan:grid-cols-2 @lg/plan:pl-12">
            <PeopleSummary title="Протестировали" people={people.finished} empty="Пока никто" />
            <PeopleSummary
              title="Ещё тестируют"
              people={people.testing}
              empty="Все закончили"
              total={total}
            />
          </div>
        )}

        <CollapsibleContent className="space-y-4 px-4 pb-4">
          {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}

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
              Пишите их в комментариях ниже. Ошибки и идеи со скриншотом присылайте кнопкой «Идея
              или ошибка» — она в оранжевой полосе вверху раздела, который тестируете (в остальных
              разделах — кнопка с жучком внизу справа, на телефоне — в меню под вашим именем). Они
              попадут в «Доработки».
            </span>
          </InfoNote>

          <div className="grid gap-3 @lg/plan:grid-cols-2">
            <PeopleList title="Протестировали" people={people.finished} empty="Пока никто" />
            <PeopleList
              title="Ещё тестируют"
              people={people.testing}
              empty="Все закончили"
              total={total}
            />
          </div>
        </CollapsibleContent>

        <DevTestComments plan={plan} focusId={focusComment} />

        <div className="px-4 pb-4">
          <Button
            variant="outline"
            className="w-full"
            aria-expanded={open}
            aria-label={`${open ? "Свернуть" : "Развернуть"}: ${plan.title}`}
            onClick={toggle}
          >
            {open ? <ChevronUp /> : <ChevronDown />}
            {open ? "Свернуть" : "Развернуть"}
          </Button>
        </div>
      </section>
    </Collapsible>
  );
}

/** Свёрнутый чек-лист: люди коротко — аватарка и имя, у тестирующих — прогресс. */
function PeopleSummary({
  title,
  people,
  empty,
  total,
}: {
  title: string;
  people: DevTestPerson[];
  empty: string;
  total?: number;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <h4 className="flex items-baseline gap-2 text-xs font-semibold text-muted-foreground">
        {title}
        <span className="font-normal tabular-nums">{people.length}</span>
      </h4>
      {people.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
          {people.map((p) => (
            <li key={p.user_id} className="flex min-w-0 max-w-full items-center gap-1.5">
              <PersonChip userId={p.user_id} size="xs" className="text-sm" />
              {total !== undefined && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {personProgressText(p, total)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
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
                  : personProgressText(p, total)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
