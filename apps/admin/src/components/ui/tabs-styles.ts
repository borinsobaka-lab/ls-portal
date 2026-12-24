/**
 * Вид табов — один на портал: сами табы (`tabs.tsx`) и то, что выглядит так
 * же, но состоит из ссылок (папки чатов на телефоне). Плашку активного рисует
 * `ActiveIndicator`. Сегменты (`segmented-control.tsx`) — тех же высоты,
 * отступов и шрифта.
 */
// Не влезли на телефон — прокручиваются вбок, а не уезжают за экран.
export const tabsListClass =
  "relative inline-flex h-10 items-center max-md:h-9 justify-center-safe rounded-full bg-muted p-1 text-muted-foreground max-md:max-w-full max-md:overflow-x-auto max-md:[scrollbar-width:none]";

// relative z-10 — текст поверх плашки; фона у триггера нет, его рисует список.
export const tabsTriggerClass =
  "relative z-10 inline-flex items-center justify-center whitespace-nowrap rounded-full px-3.5 py-1 text-sm font-medium max-md:px-3 ring-offset-background cursor-pointer transition-colors duration-200 data-[state=inactive]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed data-[state=active]:text-selected-foreground";
