/**
 * Плавающий правый нижний угол рабочей области (AdminShell и болванка
 * ShellSkeleton): действия страницы (FloatingActions) и «Сообщить об
 * ошибке» под ними (components/bug-report.tsx, решение владельца
 * 2026-11-01). На телефоне (до md) кнопки ошибки в углу нет — она в меню
 * разделов под профилем (решение владельца 2026-12-24). Запас снизу под
 * угол — `.admin-main` в styles.css.
 */
export const FLOATING_STACK_CLASS =
  "pointer-events-none fixed right-4 bottom-[calc(1rem+var(--mobile-tabbar-h,0px))] z-40 flex max-w-[calc(100vw-2rem)] flex-row items-end gap-2 sm:flex-col sm:gap-3 sm:right-6 sm:bottom-[calc(1.5rem+var(--mobile-tabbar-h,0px))] lg:right-8 lg:bottom-[calc(2rem+var(--mobile-tabbar-h,0px))]";

/**
 * Плавающая «Сообщить об ошибке» — пилюля с подписью, только с md. Цвет — меню (`--sidebar`): тёмная и в тёмной теме базы.
 */
export const BUG_BUTTON_CLASS =
  "hidden h-10 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-sm btn-pressed-always btn-pressed-float bg-sidebar font-medium text-sidebar-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:inline-flex";
