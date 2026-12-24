/**
 * Перестановка строк списка «нажать, удержать, перетащить» — расчёты без
 * React (хук — hooks/use-press-sort.ts). Строки во время переноса стоят на
 * своих местах, двигает их только transform; порядок меняется на отпускании.
 */
export type SortSpan = { start: number; size: number };

/** Куда встанет строка `from`, если её сдвинуть на `delta`: индекс в списке. */
export function sortTarget(spans: SortSpan[], from: number, delta: number): number {
  const own = spans[from];
  if (!own) return from;
  const start = own.start + delta;
  const end = start + own.size;
  let to = from;
  // Соседа обгоняем, когда край строки прошёл его середину.
  for (let i = from + 1; i < spans.length; i++) {
    if (end > spans[i].start + spans[i].size / 2) to = i;
    else break;
  }
  for (let i = from - 1; i >= 0; i--) {
    if (start < spans[i].start + spans[i].size / 2) to = i;
    else break;
  }
  return to;
}

/** Сдвиг строки `index`, пока строку `from` несут на место `to`. */
export function sortShift(spans: SortSpan[], from: number, to: number, index: number): number {
  if (index === from || !spans[from]) return 0;
  const next = spans[from + 1];
  const prev = spans[from - 1];
  // Шаг — высота переносимой строки с промежутком до соседа.
  const step = next
    ? next.start - spans[from].start
    : prev
      ? spans[from].start + spans[from].size - (prev.start + prev.size)
      : spans[from].size;
  if (from < index && index <= to) return -step;
  if (to <= index && index < from) return step;
  return 0;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
