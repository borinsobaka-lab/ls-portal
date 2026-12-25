import { useEffect } from "react";

/**
 * Высота каркаса портала на телефоне — по видимой части экрана.
 *
 * Chrome на Android с `interactive-widget=resizes-content` (мета viewport в
 * `__root.tsx`) сам ужимает страницу под клавиатуру, а Safari на iPhone —
 * нет: `100dvh` остаётся во весь экран, клавиатура накрывает низ, и браузер
 * сдвигает всю страницу, чтобы показать поле — шапка чата уезжает вверх,
 * поле ввода прыгает. Поэтому на сенсорных экранах ставим `--app-height` =
 * высота `visualViewport` (без клавиатуры), и каркас (`_authenticated/route.tsx`)
 * берёт её вместо `100dvh`; сдвиг страницы — обратно к началу.
 *
 * При увеличении щипком (`scale` ≠ 1) видимая часть тоже меньше — тогда
 * высоту не трогаем, иначе страница сжалась бы под лупу.
 */
export function useKeyboardViewport() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia("(pointer: coarse)").matches) return;
    const root = document.documentElement;
    let frame = 0;
    // Переменные на <html> наследует вся страница — пишем, только если
    // изменились (иначе браузер пересчитывал бы её стили).
    const written = new Map<string, string>();
    const put = (name: string, value: string) => {
      if (written.get(name) === value) return;
      written.set(name, value);
      root.style.setProperty(name, value);
    };
    const apply = () => {
      frame = 0;
      if (Math.abs(vv.scale - 1) > 0.01) return;
      // Вверх, а не round: высота дробная (780.57), и при округлении вниз под
      // нижней панелью оставалась щель с белым фоном страницы (Android).
      put("--app-height", `${Math.ceil(vv.height)}px`);
      // Сколько низа экрана закрыто клавиатурой: окна и меню, прибитые к низу
      // (styles.css), встают над ней. На Android страница ужимается сама — 0;
      // мелкая разница (панель браузера) — тоже не клавиатура.
      const covered = root.clientHeight - vv.height - vv.offsetTop;
      put("--keyboard-inset", `${covered > 60 ? Math.round(covered) : 0}px`);
      // Safari прокручивает документ, чтобы поле было над клавиатурой; каркас
      // уже по высоте видимой части — возвращаем страницу к началу.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    apply();
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--keyboard-inset");
    };
  }, []);
}

/**
 * Safari на iPhone приближает страницу, когда курсор попадает в поле мельче
 * 16px, а поля портала — 14px, как и остальные контролы. `maximum-scale=1`
 * это отключает; щипком Safari увеличивает по-прежнему (для жеста он этот
 * предел не соблюдает). Только iPhone и iPad: на Android предел запретил бы и
 * щипок. Зовёт `__root.tsx` — и для экрана входа.
 */
export function stopInputZoom() {
  const ios =
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!ios || !meta || meta.content.includes("maximum-scale")) return;
  meta.content += ", maximum-scale=1";
}
