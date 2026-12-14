/**
 * Версия работающей сборки портала для компонентов.
 *
 * Номер (`ADMIN_VERSION`, lib/app-version.ts) меняется с каждой выкладкой.
 * Компоненты из общих чанков (каркас, скелетоны) не импортируют его напрямую:
 * иначе с каждой версией менялся бы хэш общего чанка, а за ним — имена почти
 * всех файлов сборки, и браузеры заново качали бы весь портал. Номер кладёт
 * сюда корневой маршрут (`routes/__root.tsx` — он во входном файле, который
 * и так меняется с каждой сборкой) до первой отрисовки, на сервере и в
 * браузере.
 */
const KEY = "__PORTAL_VERSION__";

type Holder = { [KEY]?: string };

export function setRunningVersion(version: string): void {
  (globalThis as Holder)[KEY] = version;
}

export function runningVersion(): string {
  return (globalThis as Holder)[KEY] ?? "";
}
