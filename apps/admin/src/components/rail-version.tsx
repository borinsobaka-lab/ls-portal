import { runningVersion } from "@/lib/running-version";

/**
 * Версия админки в самом низу рейки — под «Выходом» (RailAccount) и в
 * скелетоне каркаса. Номер — lib/app-version.ts, сюда приходит через
 * lib/running-version.ts (не импортом: см. там).
 */
export function RailVersion() {
  const version = runningVersion();
  return (
    <span
      className="pb-1 text-[11px] leading-none text-white/55 tabular-nums"
      title={`Версия админки ${version}`}
    >
      v{version}
    </span>
  );
}
