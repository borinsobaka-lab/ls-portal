import * as React from "react";

/** Состояние вопроса «Сохранить изменения?» — components/ui/unsaved-changes.tsx. */

/** Нажатие на это внутри формы — выбор значения, то есть правка. */
const CHANGE_CLICK =
  '[role="switch"], [role="checkbox"], [role="radio"], [role="option"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="gridcell"], [role="slider"], button[name="day"], input[type="checkbox"], input[type="radio"]';

/** Ввод сюда — не правка формы, а поиск или выбор вида. */
const NOT_CHANGE_INPUT = 'input[type="search"], [cmdk-input], [data-unsaved-ignore] *';

type UnsavedForm = {
  /** Форма окна; null — окно без формы, вопрос не задаётся. */
  formRef: (form: HTMLFormElement | null) => void;
  /** Человек правил форму (событие из неё). */
  touched: (target: EventTarget | null) => void;
  /** Форму сейчас сменит другая с тем же заполненным: правки не забывать. */
  carry: () => void;
  /** Окно без вопроса при закрытии. */
  setEnabled: (enabled: boolean) => void;
};

export const UnsavedFormContext = React.createContext<UnsavedForm | null>(null);

function insideOwnDialog(target: EventTarget | null, content: HTMLElement | null) {
  if (!(target instanceof Element)) return true;
  // Событие из вложенного окна (его форма спросит сама) — не наше. Всплывающие
  // списки выбора — в порталах вне окон, они наши.
  const dialog = target.closest("[data-dialog-content]");
  return !dialog || dialog === content;
}

/** Состояние вопроса для одного `DialogContent`. */
export function useUnsavedGuard(contentRef: React.RefObject<HTMLElement | null>) {
  const form = React.useRef<HTMLFormElement | null>(null);
  const dirty = React.useRef(false);
  const enabled = React.useRef(true);
  const bypass = React.useRef(false);
  const carrying = React.useRef(false);
  const [asking, setAsking] = React.useState(false);

  const context = React.useMemo<UnsavedForm>(
    () => ({
      formRef: (el) => {
        form.current = el;
        if (!el && !carrying.current) dirty.current = false;
        // Не сразу: в разработке React (StrictMode) снимает и ставит ref дважды.
        if (el) setTimeout(() => (carrying.current = false));
      },
      touched: (target) => {
        if (insideOwnDialog(target, contentRef.current)) dirty.current = true;
      },
      carry: () => {
        carrying.current = true;
      },
      setEnabled: (value) => {
        enabled.current = value;
      },
    }),
    [contentRef],
  );

  /** Закрытие надо придержать и спросить. */
  const shouldAsk = React.useCallback(() => {
    if (bypass.current) {
      bypass.current = false;
      return false;
    }
    return enabled.current && dirty.current && !!form.current?.isConnected;
  }, []);

  return {
    context,
    shouldAsk,
    ask: () => setAsking(true),
    asking,
    setAsking,
    /** Следующее закрытие — без вопроса («Не сохранять»). */
    allowClose: () => {
      bypass.current = true;
    },
    submit: () => form.current?.requestSubmit(),
  };
}

export type UnsavedGuard = ReturnType<typeof useUnsavedGuard>;

/**
 * Для `DialogForm`: обработчики, отмечающие правку, и ref формы. Вне окна
 * (форма без `DialogContent`) — пусто.
 */
export function useUnsavedFormHandlers(confirmClose: boolean) {
  const guard = React.useContext(UnsavedFormContext);
  React.useEffect(() => {
    guard?.setEnabled(confirmClose);
  }, [guard, confirmClose]);
  return React.useMemo(() => {
    if (!guard) return null;
    return {
      ref: guard.formRef,
      onInput: (e: React.FormEvent) => {
        const t = e.target;
        if (t instanceof Element && t.matches(NOT_CHANGE_INPUT)) return;
        guard.touched(t);
      },
      onChange: (e: React.FormEvent) => {
        // Нативный select меняется событием change.
        if (e.target instanceof HTMLSelectElement) guard.touched(e.target);
      },
      onClick: (e: React.MouseEvent) => {
        const t = e.target;
        if (!(t instanceof Element)) return;
        if (t.closest("[data-unsaved-ignore]")) return;
        if (t.closest(CHANGE_CLICK)) guard.touched(t);
      },
      onDrop: (e: React.DragEvent) => {
        if (e.dataTransfer?.files?.length) guard.touched(e.target);
      },
    };
  }, [guard]);
}
