import { PORTAL_NAME } from "@/lib/brand";

/**
 * Экран загрузки портала (решение владельца 2026-12-16): пока вкладка
 * открывается и проверяется вход — логотип LFP с переливающимся свечением и
 * бегущая полоска, а не каркас-скелетон. Скелетон рабочей области (белая
 * карточка с двумя серыми полосами) на телефоне выглядел как форма входа —
 * казалось, что портал «выкинул из авторизации».
 *
 * Это pendingComponent у `_authenticated`: он же приходит в HTML с сервера
 * (у роута `ssr: false`), поэтому анимация — только CSS (`boot-*` в
 * styles.css), без хуков и данных: до проверки входа запросов быть не должно.
 * Появляется с задержкой (`boot-fade`) — при быстром входе по копии с
 * прошлого открытия экран не мелькает. При «меньше движения» стоит на месте.
 */
export function BootLoader() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="boot-fade flex h-[var(--app-height,100dvh)] w-full flex-col items-center justify-center gap-7 bg-canvas px-6"
    >
      <div className="relative isolate size-20">
        <div aria-hidden="true" className="boot-glow absolute -inset-5 -z-10 rounded-full" />
        <img
          src="/icon-192.png?v=7"
          alt=""
          width={80}
          height={80}
          decoding="async"
          fetchPriority="high"
          draggable={false}
          className="boot-float size-20 select-none rounded-[1.375rem] shadow-[0_10px_30px_-8px_rgb(26_32_39/0.55)]"
        />
      </div>
      <div className="flex flex-col items-center gap-3">
        <p className="text-sm font-semibold tracking-wide text-foreground">
          {PORTAL_NAME.startsWith("LadyFitPro") ? (
            <>
              LadyFit<span className="text-brand-on-light">Pro</span>
              {PORTAL_NAME.slice("LadyFitPro".length)}
            </>
          ) : (
            PORTAL_NAME
          )}
        </p>
        <div aria-hidden="true" className="boot-track h-1 w-28 overflow-hidden rounded-full">
          <div className="boot-bar h-full w-2/5 rounded-full" />
        </div>
        <span className="sr-only">Загрузка портала…</span>
      </div>
    </div>
  );
}
