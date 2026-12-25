import * as React from "react";

import { listItemClass, type ListItemLook } from "@/components/ui/list-item-styles";
import { cn } from "@/lib/utils";

/**
 * Строка списка, на которую нажимают: пункт всплывающего меню («⋯» у
 * раздела скриптов), блок в списке этапов звонка, выбор скрипта для ссылки.
 * Это не кнопка-действие, а строка: прямоугольник rounded-md во всю ширину,
 * текст влево, высота по содержимому (название бывает в две строки). Вид как
 * у пунктов контекстного меню.
 *
 * `active` — текущий пункт (выбранный блок, шаг звонка), `variant="outline"`
 * — строка в рамке (этапы звонка). Вид — `list-item-styles.ts`.
 */
const ListItemButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & ListItemLook
>(({ className, active, variant = "ghost", type, ...props }, ref) => (
  <button
    ref={ref}
    type={type ?? "button"}
    aria-current={active ? "true" : undefined}
    className={cn(listItemClass({ active, variant }), className)}
    {...props}
  />
));
ListItemButton.displayName = "ListItemButton";

export { ListItemButton };
