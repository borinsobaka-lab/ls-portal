/**
 * Обязательное не заполнено (решение владельца 2026-12-24): кнопка «Сохранить»
 * или «Поставить» не молчит — всплывающее «Заполните обязательные поля: …», а
 * форма прокручивается к первому красному полю и ставит в него курсор.
 *
 * Незаполненное поле помечает сама форма: `error` у `FormField` или
 * `aria-invalid` у контрола, у строк и разделов — `data-missing`.
 */
import { toast } from "sonner";

const INVALID = '[data-missing], [aria-invalid="true"]';
/** Куда ставить курсор: само поле, иначе кнопка выбора («Выбрать», «Добавить вложения»). */
const FIELDS = [
  '[aria-invalid="true"]',
  '[contenteditable="true"], textarea, input:not([type="hidden"]):not([type="file"])',
  "button",
];

/** «Заполните обязательные поля: Название, Срок»; одно поле — в единственном числе. */
export function requiredText(labels: string[]): string {
  return `Заполните ${labels.length === 1 ? "обязательное поле" : "обязательные поля"}: ${labels.join(", ")}`;
}

export function remindRequired(form: HTMLElement | null | undefined, labels: string[]) {
  // Один id: повторные нажатия не копят уведомления.
  toast.error(requiredText(labels), { id: "required-fields" });
  // Красные подписи появятся со следующей отрисовкой.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = form?.querySelector<HTMLElement>(INVALID);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      const target = FIELDS.map((q) =>
        el.matches(q) ? el : el.querySelector<HTMLElement>(q),
      ).find(Boolean);
      target?.focus({ preventScroll: true });
    }),
  );
}
