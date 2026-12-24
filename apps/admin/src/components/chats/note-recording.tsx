/**
 * Вид записи голосового и кружочка у поля чата: строка вместо поля (время,
 * волна или кольцо, «Влево — отмена»), круг с камерой над полем и сама
 * кнопка. Логика — use-note-recording.ts.
 */
import { ChevronUp, LockKeyhole, Mic, Send, Trash2, Video } from "lucide-react";

import type { NoteRecording } from "@/components/chats/use-note-recording";
import { ProgressRing } from "@/components/chats/round-player";
import { Button } from "@/components/ui/button";
import { ROUND_MAX_SECONDS } from "@/lib/chats/round";
import { formatVoiceTime } from "@/lib/chats/voice";
import { cn } from "@/lib/utils";

/** Кнопка не забирает фокус у поля — на телефоне спряталась бы клавиатура. */
const noBlur = { onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault() };

/** Живая волна записи: последние уровни громкости, свежие справа. */
function LiveWave({ levels }: { levels: number[] }) {
  const bars = 28;
  const tail = levels.slice(-bars);
  const pad = Array.from({ length: bars - tail.length }, () => 0);
  return (
    <span className="flex h-6 min-w-0 flex-1 items-center gap-[2px] overflow-hidden" aria-hidden>
      {[...pad, ...tail].map((v, i) => (
        <span
          key={i}
          className="w-[3px] shrink-0 rounded-full bg-red-500/70"
          style={{ height: `${Math.max(10, Math.round(v * 100))}%` }}
        />
      ))}
    </span>
  );
}

/** Строка записи вместо поля ввода. */
export function NoteRecordingBar({ note }: { note: NoteRecording }) {
  const { rec } = note;
  if (!rec) return null;
  return (
    <div
      className="mb-0.5 flex h-10 min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-2xl bg-border/70 pr-1 pl-3.5"
      role="status"
      aria-live="polite"
    >
      <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-red-500" />
      <span className="shrink-0 text-sm tabular-nums">{formatVoiceTime(note.elapsed())}</span>
      {rec.mode === "voice" ? (
        <LiveWave levels={note.levels()} />
      ) : (
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground tabular-nums">
          из {formatVoiceTime(ROUND_MAX_SECONDS)}
        </span>
      )}
      {rec.phase === "hold" ? (
        <span
          className="ml-auto shrink-0 truncate pr-2 text-sm text-muted-foreground transition-transform"
          style={{ transform: `translateX(${rec.dx / 2}px)`, opacity: 1 + rec.dx / 120 }}
        >
          ‹ Влево — отмена
        </span>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto shrink-0 text-destructive hover:text-destructive"
          {...noBlur}
          onClick={() => void note.finish(false)}
        >
          <Trash2 className="size-4" /> Отмена
        </Button>
      )}
    </div>
  );
}

/** Круг с камерой поверх переписки, пока записывают кружочек. */
export function RoundPreview({ note }: { note: NoteRecording }) {
  if (note.rec?.mode !== "round") return null;
  const share = note.elapsed() / ROUND_MAX_SECONDS;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 flex h-dvh items-end justify-center bg-black/55 pb-10 backdrop-blur-sm">
      <div className="relative size-[min(76vw,46dvh,22rem)] text-white">
        <div className="absolute inset-2 overflow-hidden rounded-full bg-neutral-800">
          {/* Себя видят как в зеркале; в файле кадр обычный. */}
          <video
            ref={note.attachVideo}
            muted
            playsInline
            autoPlay
            className="size-full -scale-x-100 object-cover"
          />
        </div>
        <ProgressRing share={share} />
      </div>
    </div>
  );
}

/** Кнопка «микрофон / камера»; «без рук» — «Отправить». */
export function NoteButton({ note }: { note: NoteRecording }) {
  const { rec, mode } = note;
  const locked = rec?.phase === "locked";
  const what = (rec?.mode ?? mode) === "voice" ? "голосовое" : "кружочек";
  return (
    <>
      {rec?.phase === "hold" && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-0 bottom-full z-30 mb-3 flex w-9 flex-col items-center gap-0.5 rounded-full border bg-background py-2 text-muted-foreground shadow-sm"
        >
          <LockKeyhole className="size-4" />
          <ChevronUp className="size-4 animate-bounce" />
        </span>
      )}
      <Button
        size="icon"
        className={cn(
          "mb-0.5 size-9 shrink-0 touch-none rounded-full select-none [-webkit-touch-callout:none]",
          rec?.phase === "hold"
            ? "btn-pressed-color scale-125 bg-red-500 text-white hover:bg-red-500"
            : "bg-selected text-selected-foreground hover:bg-selected/90",
        )}
        aria-label={
          locked
            ? `Отправить ${what}`
            : mode === "voice"
              ? "Голосовое: удерживайте, чтобы записать; нажмите — кружочек"
              : "Кружочек: удерживайте, чтобы записать; нажмите — голосовое"
        }
        title={
          locked
            ? `Отправить ${what}`
            : `Удерживайте — запись (${what}); отпустите — отправить; влево — отмена; вверх — без рук. Нажмите — ${mode === "voice" ? "кружочек" : "голосовое"}`
        }
        {...noBlur}
        {...note.button}
        onContextMenu={(e) => e.preventDefault()}
      >
        {locked ? (
          <Send className="size-4" />
        ) : mode === "voice" ? (
          <Mic className="size-5" />
        ) : (
          <Video className="size-5" />
        )}
      </Button>
    </>
  );
}
