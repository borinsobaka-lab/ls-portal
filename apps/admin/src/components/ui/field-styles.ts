/**
 * Внешний вид поля — один на весь портал: Input, SelectTrigger,
 * SearchableCombobox, DateRangeFilter, выбор страны в телефоне, поиск в
 * шапке. Поле — прямоугольник (rounded-md) высотой 40px (на телефоне 36px); кнопки, наоборот,
 * «пилюли» (button.tsx) — по форме видно, что заполняется, а что нажимается.
 *
 * Заливка одна везде — шапка, плашка фильтров, диалог (`bg-field`, токен
 * `--field` в styles.css); в фокусе поле белеет. Новый контрол, который
 * выглядит как поле (триггер выбора, фильтр), берёт `fieldTriggerClass` —
 * своей заливки не задаёт. Ошибка (`error` у FormField → aria-invalid) —
 * красная рамка.
 *
 * Размеров два: обычный и `sm` (32px — поле в строке свойств карточки, вровень
 * с `Button size="sm"`). Размер — пропом `fieldSize` у Input, SelectTrigger,
 * DeadlinePicker, а не классом h-… на месте. Текст в обоих — `text-sm`, как у
 * кнопок и табов; насыщенность обычная. (Safari на iPhone приближал страницу
 * при вводе в поле мельче 16px — это снято в `use-keyboard-viewport.ts`.)
 */
export const fieldClass =
  "h-10 w-full rounded-md border border-input bg-field px-3 text-sm transition-colors max-md:h-9 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20 aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-50";

export type FieldSize = "default" | "sm";

/** Классы размера поля — после `fieldClass` / `fieldTriggerClass`. */
export const fieldSizeClass: Record<FieldSize, string> = {
  default: "",
  sm: "h-8 px-2.5 max-md:h-8",
};

/** Поле-кнопка: открывает список, календарь, выбор страны. Шеврон — справа. */
export const fieldTriggerClass = `${fieldClass} flex cursor-pointer items-center justify-between gap-2 whitespace-nowrap text-left`;
