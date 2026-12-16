/**
 * Вложения «Сообщить об ошибке» (решение владельца 2026-12-16): скриншоты и
 * видео, до 5 файлов, до 200 МБ каждый. Закрытый бакет `bug-reports`, папка —
 * автор (`<человек>/…`); загрузка — с докачкой (lib/resumable-upload.ts),
 * картинка уходит как есть, рядом — миниатюра. Схема —
 * db/migrations/2026-12-16_zz_bug_report_files.sql.
 */
export const BUG_REPORT_BUCKET = "bug-reports";
export const BUG_REPORT_MAX_FILES = 5;
export const BUG_REPORT_MAX_BYTES = 200 * 1024 * 1024;
/** Что предлагает окно выбора файла. */
export const BUG_REPORT_ACCEPT = "image/*,video/*";

export type BugReportFile = {
  path: string;
  name: string;
  mime: string;
  size?: number;
  thumb?: string;
  width?: number;
  height?: number;
};

export type BugReportFileKind = "image" | "video";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;

/** Картинка, видео или ничего (тип браузер даёт не всегда — смотрим и на расширение). */
export function bugReportFileKind(mime: string, name = ""): BugReportFileKind | null {
  if (/^image\//i.test(mime)) return "image";
  if (/^video\//i.test(mime)) return "video";
  if (mime && mime !== "application/octet-stream") return null;
  if (IMAGE_EXT.test(name)) return "image";
  if (VIDEO_EXT.test(name)) return "video";
  return null;
}

/**
 * Какие из выбранных файлов взять: только картинки и видео, не больше
 * 200 МБ, всего не больше 5 вместе с уже приложенными. Остальные — с
 * причиной для подсказки.
 */
export function pickBugReportFiles<F extends { name: string; type: string; size: number }>(
  already: number,
  files: F[],
): { accepted: F[]; problems: string[] } {
  const accepted: F[] = [];
  const problems: string[] = [];
  let skippedByCount = 0;
  for (const f of files) {
    if (!bugReportFileKind(f.type, f.name)) {
      problems.push(`«${f.name}» — не картинка и не видео`);
    } else if (f.size > BUG_REPORT_MAX_BYTES) {
      problems.push(`«${f.name}» — больше 200 МБ`);
    } else if (already + accepted.length >= BUG_REPORT_MAX_FILES) {
      skippedByCount++;
    } else {
      accepted.push(f);
    }
  }
  if (skippedByCount > 0) {
    problems.push(`Можно приложить не больше ${BUG_REPORT_MAX_FILES} файлов`);
  }
  return { accepted, problems };
}

/** Подпись числа вложений: «2 файла». */
export function bugReportFilesLabel(n: number): string {
  const d10 = n % 10;
  const d100 = n % 100;
  const word =
    d10 === 1 && d100 !== 11
      ? "файл"
      : d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)
        ? "файла"
        : "файлов";
  return `${n} ${word}`;
}
