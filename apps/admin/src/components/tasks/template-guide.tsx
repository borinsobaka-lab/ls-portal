/**
 * «Упрощённый вид» постановки по шаблону (решение владельца 2026-12-24): поля
 * по одному шагу, как анкета, — для тех, кому трудно сориентироваться в полной
 * форме. Описание шаблона всё время сверху; «Назад», «Далее», необязательное —
 * «Пропустить»; в конце — проверка и «Поставить задачу». Состояние полей и
 * постановка — у формы (task-form.tsx): «Полная карточка» открывает её с тем же
 * заполненным. Шаги и тексты — lib/tasks/template-steps.ts.
 */
import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, LayoutList, Loader2, Pencil } from "lucide-react";

import { RequiredMark } from "@/components/tasks/task-bits";
import { TemplateAbout } from "@/components/tasks/template-start";
import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { remindRequired } from "@/lib/required-fields";
import { STEP_TEXT, templateSteps, type GuideStep } from "@/lib/tasks/template-steps";
import { fieldLabel, TEMPLATE_FIELDS } from "@/lib/tasks/templates";
import type { TaskTemplate, TemplateField } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

/** Двойное нажатие «Далее» не должно поставить задачу на открывшейся проверке. */
const DOUBLE_CLICK_MS = 600;

const labelOf = (s: GuideStep) => (s === "title" ? "Название задачи" : fieldLabel(s));

export function TemplateGuide({
  template,
  title,
  values,
  filled,
  renderStep,
  saving,
  submitLabel,
  onSubmit,
  onFull,
  onClose,
}: {
  template: TaskTemplate;
  title: string;
  /** Заполненное словами — для проверки (`summaryValues`). */
  values: Partial<Record<TemplateField, string>>;
  filled: ReadonlySet<TemplateField>;
  /** Поле шага; `missing` — пробовали пройти дальше, не заполнив. */
  renderStep: (step: Exclude<GuideStep, "review">, missing: boolean) => ReactNode;
  saving: boolean;
  submitLabel: string;
  onSubmit: (form: HTMLFormElement) => void;
  /** Та же задача полной формой. */
  onFull: () => void;
  onClose: () => void;
}) {
  const steps = templateSteps(template);
  const last = steps.length - 1;
  const [at, setAt] = useState(0);
  // Поле открыли с проверки: «Далее» возвращает туда же.
  const [fromReview, setFromReview] = useState(false);
  const [tried, setTried] = useState<GuideStep | null>(null);
  const shownAt = useRef(0);
  const step = steps[at];

  const isRequired = (s: GuideStep) =>
    s === "title" || template.required.includes(s as TemplateField);
  const isEmpty = (s: GuideStep) =>
    s === "title" ? !title.trim() : s !== "review" && !filled.has(s);
  const blocked = (s: GuideStep) => isRequired(s) && isEmpty(s);

  const go = (i: number, review = false) => {
    shownAt.current = Date.now();
    setAt(i);
    setTried(null);
    setFromReview(review);
  };
  const next = (form: HTMLFormElement) => {
    if (blocked(step)) {
      setTried(step);
      remindRequired(form, [labelOf(step)]);
      return;
    }
    go(fromReview ? last : at + 1);
  };
  const finish = (form: HTMLFormElement) => {
    const empty = steps.filter(blocked);
    if (empty.length) {
      go(steps.indexOf(empty[0]), true);
      setTried(empty[0]);
      remindRequired(form, empty.map(labelOf));
      return;
    }
    onSubmit(form);
  };

  const missing = tried === step && blocked(step);
  const skip = step !== "review" && !isRequired(step) && isEmpty(step);
  const text = STEP_TEXT[step];
  return (
    <DialogForm
      data-narrow=""
      onSubmit={(form, submitter) => {
        if (saving) return;
        // Без кнопки — «Сохранить» в вопросе о закрытии окна: сразу поставить.
        if (!submitter) return finish(form);
        if (step !== "review") return next(form);
        if (Date.now() - shownAt.current > DOUBLE_CLICK_MS) finish(form);
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>Новая задача</DialogTitle>
        <DialogDescription className="break-words">Шаблон «{template.name}»</DialogDescription>
        <div className="mt-3 flex items-center gap-3">
          <div
            className="flex flex-1 gap-1"
            role="progressbar"
            aria-label="Шаги"
            aria-valuemin={1}
            aria-valuemax={steps.length}
            aria-valuenow={at + 1}
          >
            {steps.map((s, i) => (
              <span
                key={s}
                className={cn("h-1.5 flex-1 rounded-full bg-muted", i <= at && "bg-primary")}
              />
            ))}
          </div>
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            Шаг {at + 1} из {steps.length}
          </span>
        </div>
      </DialogHeader>
      {template.description && (
        // Вне прокрутки: описание шаблона видно на каждом шаге.
        <div className="max-h-[30dvh] shrink-0 overflow-y-auto px-4 pt-4 sm:px-6">
          <TemplateAbout template={template} />
        </div>
      )}
      <DialogBody>
        <div className="min-h-52 space-y-4" key={step}>
          <div className="space-y-1">
            <h3 className="text-lg font-semibold">
              {text.title}
              {isRequired(step) && <RequiredMark />}
            </h3>
            <p className="text-sm text-muted-foreground">{text.hint}</p>
          </div>
          {step === "review" ? (
            <Review
              rows={[
                { step: "title", value: title.trim() },
                ...TEMPLATE_FIELDS.filter((f) => values[f.key] || steps.includes(f.key)).map(
                  (f) => ({ step: f.key, value: values[f.key] ?? "" }),
                ),
              ]}
              canEdit={(s) => steps.includes(s)}
              isRequired={isRequired}
              onEdit={(s) => go(steps.indexOf(s), true)}
            />
          ) : (
            <div className="space-y-2" data-missing={missing || undefined}>
              {renderStep(step, missing)}
              {missing && (
                <p role="alert" className="text-sm text-destructive">
                  Заполните это поле, чтобы пойти дальше
                </p>
              )}
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter className="items-center">
        <Button
          variant="ghost"
          className="max-sm:basis-full sm:mr-auto"
          title="Вся задача на одном экране; заполненное сохранится"
          onClick={onFull}
        >
          <LayoutList /> Полная карточка
        </Button>
        {at === 0 ? (
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
        ) : (
          <Button variant="outline" onClick={() => go(fromReview ? last : at - 1)}>
            <ChevronLeft /> Назад
          </Button>
        )}
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="animate-spin" />}
          {step === "review" ? (
            submitLabel
          ) : (
            <>
              {skip ? "Пропустить" : fromReview ? "Готово" : "Далее"}
              <ChevronRight />
            </>
          )}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}

function Review({
  rows,
  canEdit,
  isRequired,
  onEdit,
}: {
  rows: { step: GuideStep; value: string }[];
  canEdit: (s: GuideStep) => boolean;
  isRequired: (s: GuideStep) => boolean;
  onEdit: (s: GuideStep) => void;
}) {
  return (
    <div className="divide-y rounded-lg border">
      {rows.map(({ step, value }) => {
        const body = (
          <>
            <span className="w-32 shrink-0 text-muted-foreground max-sm:w-28">
              {labelOf(step)}
              {isRequired(step) && <RequiredMark />}
            </span>
            <span
              className={cn(
                "line-clamp-3 min-w-0 flex-1 break-words",
                !value && "text-muted-foreground",
              )}
            >
              {value || (step === "assignee" ? "Вы" : "Не заполнено")}
            </span>
          </>
        );
        const row = "flex w-full items-start gap-3 px-3 py-2.5 text-left text-sm";
        return canEdit(step) ? (
          <button
            key={step}
            type="button"
            className={cn(row, "cursor-pointer hover:bg-muted/50")}
            aria-label={`Изменить: ${labelOf(step)}`}
            onClick={() => onEdit(step)}
          >
            {body}
            <Pencil className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          </button>
        ) : (
          <div key={step} className={row}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
