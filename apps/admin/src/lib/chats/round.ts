/**
 * Кружочки — видеосообщения до минуты (решение владельца 2026-12-24, как в
 * Telegram): вложение `chat-files` с пометкой `round`, длительностью и первым
 * кадром миниатюрой (db/migrations/2026-12-24_zzzzzz_chat_folders_round_calls.sql).
 *
 * Сжатие — прямо во время записи, аппаратным кодировщиком телефона: камера
 * сразу отдаёт квадрат 480×480, запись идёт с заданным битрейтом (~5 МБ за
 * минуту). После записи ничего не пересжимается — телефон не греется и не
 * заставляет ждать. Круг — только на экране, в файле обычный квадрат.
 * Здесь — без браузера: форматы, пределы, подписи.
 */
import type { ChatAttachment } from "./types";

export const ROUND_MAX_SECONDS = 60;
export const ROUND_SIZE = 480;
export const ROUND_VIDEO_BPS = 600_000;
export const ROUND_AUDIO_BPS = 48_000;

/**
 * MP4 (H.264 + AAC) играет везде, и пишет его почти всегда «железо»; дальше —
 * WebM для браузеров без MP4 (Firefox). VP9 на телефонах кодируется
 * процессором — его не берём.
 */
const ROUND_MIME_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01E,opus",
  "video/mp4",
  "video/webm;codecs=h264,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

export function pickRoundMime(isSupported: (mime: string) => boolean): string {
  return ROUND_MIME_CANDIDATES.find((m) => isSupported(m)) ?? "";
}

/** «Кружочек 2026-12-24 14-05.mp4». */
export function roundFileName(at: Date, mime: string): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const ext = /mp4/.test(mime) ? "mp4" : "webm";
  return `Кружочек ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}-${p(at.getMinutes())}.${ext}`;
}

export const isRound = (a: Pick<ChatAttachment, "round" | "mime">) =>
  !!a.round && /^video\//.test(a.mime);
