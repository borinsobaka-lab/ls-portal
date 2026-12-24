/**
 * Плавающий правый нижний угол рабочей области (AdminShell и болванка
 * ShellSkeleton): действия страницы (FloatingActions) и «Сообщить об
 * ошибке» (components/bug-report.tsx, решение владельца 2026-11-01). С sm —
 * колонкой, кнопка ошибки под действиями; на телефоне — строкой, кнопка
 * ошибки справа от действий (решение владельца 2026-12-17: друг над другом
 * они занимали пол-экрана). Запас снизу под угол — `.admin-main` в styles.css.
 */
export const FLOATING_STACK_CLASS =
  "pointer-events-none fixed right-4 bottom-[calc(1rem+var(--mobile-tabbar-h,0px))] z-40 flex max-w-[calc(100vw-2rem)] flex-row items-end gap-2 sm:flex-col sm:gap-3 sm:right-6 sm:bottom-[calc(1.5rem+var(--mobile-tabbar-h,0px))] lg:right-8 lg:bottom-[calc(2rem+var(--mobile-tabbar-h,0px))]";

/**
 * Кнопка «Сообщить об ошибке»: с sm — пилюля с подписью, на телефоне —
 * круглая 44px. Цвет — меню (`--sidebar`): тёмная и в тёмной теме базы.
 */
export const BUG_BUTTON_CLASS =
  "inline-flex size-11 shrink-0 items-center justify-center gap-2 rounded-full btn-pressed-always btn-pressed-float bg-sidebar font-medium text-sidebar-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-10 sm:w-auto sm:px-4 sm:text-sm";
