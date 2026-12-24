import * as React from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { FieldAriaContext, FieldIdContext } from "@/components/ui/field-context";
import { FieldHint } from "@/components/ui/field-hint";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Info } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Строительные блоки форм — один вид во всех диалогах и формах страниц
 * (см. .interface-design/system.md, «Формы»).
 *
 * FormField раздаёт id через контекст: Input, Textarea, SelectTrigger и
 * SearchableCombobox берут его сами, поэтому подпись связана с полем (клик по
 * подписи ставит фокус, скринридер читает подпись) без ручных id в каждой
 * форме. Если в поле несколько контролов (диапазон дат и т. п.), передай
 * `htmlFor={null}` — тогда id не раздаётся и дубликатов не будет.
 */

export function FormField({
  label,
  hint,
  tip,
  optional,
  required,
  error,
  htmlFor,
  className,
  children,
}: {
  label?: React.ReactNode;
  /** Пояснение под полем — мелким серым. */
  hint?: React.ReactNode;
  /**
   * Подсказка за значком «?» у подписи: зачем поле и что с ним происходит
   * дальше. Коротко, 1–2 предложения; у очевидных полей (имя, телефон) не нужна.
   */
  tip?: React.ReactNode;
  /** Пометка «(необязательно)» после подписи. */
  optional?: boolean;
  /**
   * Красная звёздочка после подписи: без поля форма не сохранится (решение
   * владельца 2026-10-11). Ставить ровно тем полям, которые проверяет
   * обработчик сохранения.
   */
  required?: boolean;
  /**
   * Ошибка поля — красным под полем, у контрола красная рамка и
   * aria-invalid. Показывать рядом с полем, а не только тостом: тост
   * исчезает и не говорит, какое поле поправить.
   */
  error?: React.ReactNode;
  /** Свой id контрола; null — не связывать подпись (несколько контролов). */
  htmlFor?: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  const autoId = React.useId();
  const id = htmlFor === null ? undefined : (htmlFor ?? autoId);
  const hintId = hint && id ? `${id}-hint` : undefined;
  const errorId = error && id ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  const invalid = Boolean(error);
  const aria = React.useMemo(
    () => ({ id, required, describedBy, invalid }),
    [id, required, describedBy, invalid],
  );
  return (
    <FieldIdContext.Provider value={id}>
      <FieldAriaContext.Provider value={aria}>
        <div
          className={cn("space-y-2", className)}
          data-missing={(required && invalid) || undefined}
        >
          {label && (
            <div className="flex items-center gap-1">
              <Label htmlFor={id}>
                {label}
                {required && (
                  <span aria-hidden="true" className="ml-0.5 text-destructive">
                    *
                  </span>
                )}
                {optional && (
                  <span className="ml-1 font-normal text-muted-foreground">(необязательно)</span>
                )}
              </Label>
              {tip && <FieldHint>{tip}</FieldHint>}
            </div>
          )}
          {children}
          {error && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          {hint && (
            <p id={hintId} className="text-xs text-muted-foreground">
              {hint}
            </p>
          )}
        </div>
      </FieldAriaContext.Provider>
    </FieldIdContext.Provider>
  );
}

/**
 * Включатель с подписью — строка в рамке, переключатель справа. Вся строка
 * кликабельна (label вокруг Switch). Для да/нет-настроек в формах вместо
 * голых чекбоксов.
 *
 * label связан со Switch через htmlFor: без него «подписанным» контролом
 * становился первый нажимаемый потомок — кнопка «?» подсказки (`tip`), и
 * клик по тексту строки открывал подсказку вместо переключения.
 */
export function SwitchRow({
  title,
  hint,
  tip,
  checked,
  onCheckedChange,
  disabled,
  className,
}: {
  title: React.ReactNode;
  hint?: React.ReactNode;
  /** Подсказка за значком «?» у заголовка — как у FormField. */
  tip?: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  const switchId = React.useId();
  return (
    <label
      htmlFor={switchId}
      className={cn(
        "flex cursor-pointer items-center justify-between gap-4 rounded-md border p-3 max-md:py-2.5",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <span className="space-y-0.5">
        <span className="flex items-center gap-1 text-sm font-medium">
          {title}
          {tip && <FieldHint>{tip}</FieldHint>}
        </span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch
        id={switchId}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      />
    </label>
  );
}

/** Вариант с чекбоксом — для выбора из нескольких (сегменты, «Безлимит» у поля). */
export function CheckboxOption({
  checked,
  onCheckedChange,
  disabled,
  children,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-2 text-sm",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(v === true)}
        disabled={disabled}
      />
      <span>{children}</span>
    </label>
  );
}

/**
 * Пояснение внутри формы или над таблицей. muted — итог, подсказка в форме;
 * info — нейтральное сообщение, которое важно не пропустить (синий
 * «информационный» палитры статусов); warning — предупреждение о
 * последствиях; empty — пустой список внутри формы.
 *
 * help — голубая плашка с «i»: на новых страницах её НЕ ставим (решение
 * владельца 2026-12-24) — как устроен раздел, пишем в «Справку»
 * (components/help/content/). Осталась в «Аналитике» и там, где кнопки
 * «Справка» ещё нет; следит src/lib/help.test.ts.
 */
export function InfoNote({
  variant = "muted",
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  variant?: "muted" | "info" | "help" | "warning" | "empty";
}) {
  if (variant === "help") {
    return (
      <HelpNote className={className} {...props}>
        {children}
      </HelpNote>
    );
  }
  return (
    <div
      className={cn(
        // Текст плашек — 14 px (решение владельца 2026-12-17: 12 px в
        // подсказках и плашках читались с трудом).
        "rounded-md border p-3 text-sm",
        // muted и empty — непрозрачные: на канве полупрозрачная подложка
        // сливалась с серым фоном (на белом вид тот же — --field = muted 40%
        // поверх белого).
        variant === "muted" && "bg-field text-muted-foreground dark:bg-muted/40",
        // dark: — тёмная тема базы знаний (html.dark.kb-dark).
        variant === "info" &&
          "border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-100",
        variant === "warning" &&
          "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-100",
        variant === "empty" && "border-dashed bg-background text-center text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Голубая плашка (InfoNote help). На телефоне — две строки и «Подробнее» (решение владельца
 * 2026-12-24: справка целиком занимала пол-экрана над списком); короткая и на
 * компьютере — вся сразу.
 */
function HelpNote({ className, children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const [open, setOpen] = React.useState(false);
  const [clipped, setClipped] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Раскрытая не обрезана — но «Свернуть» нужно оставить.
    const measure = () => {
      if (!open) setClipped(el.scrollHeight > el.clientHeight + 2);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, children]);
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950 max-md:gap-2 max-md:px-3 max-md:py-2",
        "dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-100",
        className,
      )}
      {...props}
    >
      <Info className="mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-300" aria-hidden />
      <div className="min-w-0 flex-1">
        <div ref={ref} className={cn("space-y-1", !open && "max-md:line-clamp-2")}>
          {children}
        </div>
        {clipped && (
          <button
            type="button"
            aria-expanded={open}
            className="tap-area relative mt-0.5 cursor-pointer py-0.5 font-medium text-sky-700 md:hidden dark:text-sky-300"
            onClick={() => setOpen(!open)}
          >
            {open ? "Свернуть" : "Подробнее"}
          </button>
        )}
      </div>
    </div>
  );
}
