/**
 * «Разработка» (решение владельца 2026-12-16): доска заявок на доработки из
 * «Сообщить об ошибке». Статусы, подписи и раскладка по колонкам — без React
 * и запросов (+ тест). Схема — db/migrations/2026-12-16_zzz_dev_section.sql.
 */
import type { BugReportFile } from "@/lib/bug-reports/files";

export const DEV_STATUSES = ["new", "in_progress", "review", "done"] as const;
export type DevStatus = (typeof DEV_STATUSES)[number];

export const DEV_STATUS_LABEL: Record<DevStatus, string> = {
  new: "Новое",
  in_progress: "В работе",
  review: "Проверка",
  done: "Готово",
};

/** Точка у заголовка колонки и у статуса в окне заявки. */
export const DEV_STATUS_DOT: Record<DevStatus, string> = {
  new: "bg-red-500",
  in_progress: "bg-sky-500",
  review: "bg-amber-400",
  done: "bg-emerald-500",
};

/**
 * Подложка колонки — свой светлый тон статуса (решение владельца 2026-12-16:
 * серые колонки сливались с канвой); карточки на ней — белые.
 */
export const DEV_STATUS_COLUMN: Record<DevStatus, string> = {
  new: "border-red-200 bg-red-50 dark:border-red-400/25 dark:bg-red-400/10",
  in_progress: "border-sky-200 bg-sky-50 dark:border-sky-400/25 dark:bg-sky-400/10",
  review: "border-amber-200 bg-amber-50 dark:border-amber-400/25 dark:bg-amber-400/10",
  done: "border-emerald-200 bg-emerald-50 dark:border-emerald-400/25 dark:bg-emerald-400/10",
};

export type DevReport = {
  id: string;
  user_id: string | null;
  author_name: string | null;
  author_email: string | null;
  page_path: string;
  page_title: string | null;
  message: string;
  app_version: string | null;
  user_agent: string | null;
  viewport: string | null;
  created_at: string;
  status: DevStatus;
  status_at: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  attachments: BugReportFile[] | null;
};

export const isDevStatus = (value: unknown): value is DevStatus =>
  typeof value === "string" && (DEV_STATUSES as readonly string[]).includes(value);

/**
 * Карточки по колонкам. «Новое» — новые первыми (свежая заявка сверху),
 * остальные — по времени последнего переноса, свежие сверху.
 */
export function devColumns(rows: DevReport[]): Record<DevStatus, DevReport[]> {
  const out: Record<DevStatus, DevReport[]> = { new: [], in_progress: [], review: [], done: [] };
  for (const r of rows) out[isDevStatus(r.status) ? r.status : "new"].push(r);
  const moved = (r: DevReport) => r.status_at ?? r.resolved_at ?? r.created_at;
  out.new.sort((a, b) => b.created_at.localeCompare(a.created_at));
  for (const s of ["in_progress", "review", "done"] as const)
    out[s].sort((a, b) => moved(b).localeCompare(moved(a)));
  return out;
}

/** Перенести карточку в кэше сразу, до ответа базы. */
export function moveDevReport(
  rows: DevReport[],
  id: string,
  status: DevStatus,
  now: string,
): DevReport[] {
  return rows.map((r) =>
    r.id === id && r.status !== status
      ? {
          ...r,
          status,
          status_at: now,
          resolved_at: status === "done" ? (r.resolved_at ?? now) : null,
        }
      : r,
  );
}

/** Заголовок вкладки без хвоста «— Портал»: короче на карточке. */
export const devPageLabel = (r: Pick<DevReport, "page_title" | "page_path">) =>
  r.page_title?.replace(/\s+[—-]\s+[^—-]+$/, "").trim() || r.page_path;

/** «3 заявки», «1 заявка», «5 заявок». */
export function devCountLabel(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "заявка"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "заявки"
        : "заявок";
  return `${n} ${word}`;
}
