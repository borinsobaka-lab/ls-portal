import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { useRootFlag } from "@/hooks/use-root-flag";

/** Окно встало на место; вне окон — сразу да. */
const WindowReady = createContext(true);

/** Только признак `data-window-open` (см. WindowStage) — окнам на голом Radix. */
export function WindowOpenFlag() {
  useRootFlag("window-open");
  return null;
}

/** Не дождались конца анимации (вкладка скрыта, анимация отключена) — всё равно готово. */
const READY_FALLBACK_MS = 450;

/**
 * «Сначала окно, потом содержимое». Тяжёлое содержимое (карточка задачи,
 * справка), построенное вместе с окном, держало бы первый кадр: на телефоне
 * окно появлялось через полсекунды после нажатия. Такое содержимое, пока
 * `false`, рисует болванку своей раскладки, а данные уже запрашивает; окно
 * доехало — содержимое встаёт. Лёгким окнам и формам это не нужно.
 */
export const useWindowReady = () => useContext(WindowReady);

/**
 * Обёртка содержимого окна — внутри Content у Dialog, AlertDialog и Sheet
 * (`window` — сам Content, чью анимацию ждём).
 *
 * `data-window-open` на `<html>`: пока открыто окно с подложкой, нажатия мимо
 * него ловит подложка, и запрет нажатий на `<body>`, который ставит Radix,
 * лишний — а он наследуется, и браузер пересчитывал стили всей страницы дважды
 * за каждое окно (styles.css, `html[data-window-open] body`). У списков и меню
 * подложки нет — для них запрет остаётся.
 */
export function WindowStage({
  window: windowRef,
  children,
}: {
  window: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(false);
  useRootFlag("window-open");
  useEffect(() => {
    const el = windowRef.current;
    const done = () => startTransition(() => setReady(true));
    const onEnd = (e: AnimationEvent) => {
      if (e.target === el) done();
    };
    el?.addEventListener("animationend", onEnd);
    const timer = window.setTimeout(done, READY_FALLBACK_MS);
    return () => {
      el?.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
    };
  }, [windowRef]);
  return <WindowReady.Provider value={ready}>{children}</WindowReady.Provider>;
}
