import { useCallback, useRef, type ForwardedRef } from "react";

/** Свой ref на элемент, который нужен и снаружи (forwardRef): `[ref, setRef]`. */
export function useSharedRef<T>(outer: ForwardedRef<T>) {
  const inner = useRef<T | null>(null);
  const set = useCallback(
    (el: T | null) => {
      inner.current = el;
      if (typeof outer === "function") outer(el);
      else if (outer) outer.current = el;
    },
    [outer],
  );
  return [inner, set] as const;
}
