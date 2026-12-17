/**
 * Плавающий правый нижний угол рабочей области (AdminShell и болванка
 * ShellSkeleton): действия страницы (FloatingActions) и «Сообщить об
 * ошибке» (components/bug-report.tsx, решение владельца 2026-11-01). С sm —
 * колонкой, кнопка ошибки под действиями; на телефоне — строкой, кнопка
 * ошибки справа от действий (решение владельца 2026-12-17: друг над другом
 * они занимали пол-экрана). Запас снизу под угол — `.admin-main` в styles.css; над
 * полосой «Раздел в разработке» угол поднимается на её высоту
 * (`--preview-stripe-h`).
 */
export const FLOATING_STACK_CLASS =
  "pointer-events-none fixed right-4 bottom-[calc(1rem+var(--preview-stripe-h,0px)+var(--mobile-tabbar-h,0px))] z-40 flex max-w-[calc(100vw-2rem)] flex-row items-end gap-3 sm:flex-col sm:right-6 sm:bottom-[calc(1.5rem+var(--preview-stripe-h,0px)+var(--mobile-tabbar-h,0px))] lg:right-8 lg:bottom-[calc(2rem+var(--preview-stripe-h,0px)+var(--mobile-tabbar-h,0px))]";

/**
 * Кнопка «Сообщить об ошибке»: с sm — пилюля с подписью, на телефоне —
 * круглая 48px. Цвет — меню (`--sidebar`): тёмная и в тёмной теме базы.
 */
export const BUG_BUTTON_CLASS =
  "inline-flex size-12 shrink-0 items-center justify-center gap-2 rounded-full bg-sidebar font-medium text-sidebar-foreground shadow-[0_10px_24px_-6px_rgb(0_0_0/0.28),0_2px_6px_-1px_rgb(0_0_0/0.12)] ring-1 ring-white/10 transition hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-10 sm:w-auto sm:px-4 sm:text-sm";
