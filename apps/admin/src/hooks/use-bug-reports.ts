import { useShellPart } from "@/lib/shell/counts";

/**
 * Неразобранные «Сообщения об ошибках» (суперадминистратору) — счётчик на
 * «Управлении» в рейке и у пункта его меню. Ключ общий: оба места делят один
 * запрос; страница раздела сбрасывает его вместе со своим списком. Число —
 * часть общего запроса счётчиков каркаса (lib/shell/counts.ts); новое
 * сообщение приходит событием Realtime «shell».
 */
export function useOpenBugReports(enabled: boolean): number {
  const { data = 0 } = useShellPart("bugs", enabled);
  return enabled ? data : 0;
}
