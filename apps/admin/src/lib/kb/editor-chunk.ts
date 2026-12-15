/**
 * Кусок редактора BlockNote (components/kb/kb-document.tsx, около 1 МБ):
 * при чтении он не нужен — текст рисует лёгкий показ (kb-content.tsx).
 */
export const loadKbEditor = () => import("@/components/kb/kb-document");

/**
 * Загрузить редактор заранее — тому, кто может править: по наведению на
 * «Редактировать» и в простое после открытия текста.
 */
export function preloadKbEditor(): void {
  void loadKbEditor().catch(() => undefined);
}

/** `preloadKbEditor` в простое браузера; возвращает отмену. */
export function preloadKbEditorWhenIdle(): () => void {
  if (typeof window === "undefined") return () => undefined;
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(preloadKbEditor, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const t = window.setTimeout(preloadKbEditor, 2000);
  return () => window.clearTimeout(t);
}
