/**
 * Запись голосового и кружочка одной кнопкой у поля чата (как в Telegram):
 *
 * - коротко нажать — переключить «микрофон ↔ камера» (помнится в браузере);
 * - удерживать — запись, отпустить — отправить, увести влево — отмена, вверх —
 *   «без рук» (кнопка становится «Отправить»);
 * - предел (15 минут голосовое, минута кружочек) — уходит само, Esc — отмена.
 *
 * Запись начинается через `HOLD_MS` — короткое нажатие камеру не включает.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { toast } from "sonner";

import { pausePlayback } from "@/lib/chats/playback";
import { ROUND_MAX_SECONDS, roundFileName } from "@/lib/chats/round";
import { startRoundRecording, type RoundRecorder } from "@/lib/chats/round-recorder";
import { holdGesture, VOICE_MAX_SECONDS, voiceFileName } from "@/lib/chats/voice";
import {
  canRecordVoice,
  MicUnavailable,
  startVoiceRecording,
  type VoiceRecorder,
} from "@/lib/chats/voice-recorder";

const HOLD_MS = 180;
const MODE_KEY = "chat_note_mode";

export type NoteMode = "voice" | "round";

/** Поля вложения, которыми голосовое или кружочек отличается от файла. */
export type NoteFields =
  | { voice: true; duration: number; waveform: number[] }
  | { round: true; duration: number; width: number; height: number };

/** Идёт запись: держат кнопку или «без рук». */
type Recording = { mode: NoteMode; phase: "hold" | "locked"; dx: number };

type Active = {
  x: number;
  y: number;
  phase: Recording["phase"];
  failed: boolean;
  /** Клик после жеста «вверх» — не «Отправить». */
  skipClick: boolean;
} & ({ mode: "voice"; recorder: VoiceRecorder } | { mode: "round"; recorder: RoundRecorder });

function readMode(): NoteMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === "round" ? "round" : "voice";
  } catch {
    return "voice";
  }
}

export function useNoteRecording(
  onReady: (file: File, note: NoteFields, poster: Blob | null) => void,
) {
  const [supported, setSupported] = useState(false);
  const [mode, setMode] = useState<NoteMode>("voice");
  useEffect(() => {
    setSupported(canRecordVoice());
    setMode(readMode());
  }, []);
  const [rec, setRec] = useState<Recording | null>(null);
  const active = useRef<Active | null>(null);
  /** Кнопку нажали, но ещё не удержали. */
  const pressed = useRef<{ timer: number; x: number; y: number } | null>(null);
  const [, setTick] = useState(0);
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  });

  const finish = useCallback(async (send: boolean) => {
    const r = active.current;
    if (!r) return;
    active.current = null;
    setRec(null);
    if (!send) {
      r.recorder.cancel();
      return;
    }
    const short = () => {
      if (r.failed) return;
      toast.info(
        r.mode === "voice"
          ? "Удерживайте микрофон, пока говорите — отпустите, чтобы отправить"
          : "Удерживайте камеру, пока записываете — отпустите, чтобы отправить",
      );
    };
    if (r.mode === "voice") {
      const out = await r.recorder.stop();
      if (!out) return short();
      const file = new File([out.blob], voiceFileName(new Date(), out.mime), { type: out.mime });
      onReadyRef.current(
        file,
        { voice: true, duration: out.duration, waveform: out.waveform },
        null,
      );
      return;
    }
    const out = await r.recorder.stop();
    if (!out) return short();
    const file = new File([out.blob], roundFileName(new Date(), out.mime), { type: out.mime });
    onReadyRef.current(
      file,
      { round: true, duration: out.duration, width: out.width, height: out.height },
      out.poster,
    );
  }, []);

  // Время и живая волна, предел длины, Esc — отмена.
  useEffect(() => {
    if (!rec) return;
    const max = rec.mode === "voice" ? VOICE_MAX_SECONDS : ROUND_MAX_SECONDS;
    const t = window.setInterval(() => {
      setTick((n) => n + 1);
      if ((active.current?.recorder.elapsed() ?? 0) >= max) void finish(true);
    }, 100);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void finish(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [rec, finish]);
  // Ушли из чата посреди записи — микрофон и камеру выключаем.
  useEffect(
    () => () => {
      if (pressed.current) window.clearTimeout(pressed.current.timer);
      active.current?.recorder.cancel();
    },
    [],
  );

  const begin = (x: number, y: number) => {
    pressed.current = null;
    pausePlayback();
    const common = { x, y, phase: "hold" as const, failed: false, skipClick: false };
    const r: Active =
      mode === "voice"
        ? { ...common, mode, recorder: startVoiceRecording() }
        : { ...common, mode, recorder: startRoundRecording() };
    active.current = r;
    setRec({ mode, phase: "hold", dx: 0 });
    r.recorder.ready.then(
      () => navigator.vibrate?.(15),
      (err: unknown) => {
        r.failed = true;
        if (active.current === r) {
          active.current = null;
          setRec(null);
        }
        toast.error(
          err instanceof MicUnavailable
            ? err.message
            : mode === "voice"
              ? "Не удалось включить микрофон"
              : "Не удалось включить камеру",
        );
      },
    );
  };

  const switchMode = () => {
    const next: NoteMode = mode === "voice" ? "round" : "voice";
    setMode(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {
      // приватный режим — не запомнится
    }
    toast.info(
      next === "round"
        ? "Кружочек: удерживайте кнопку, чтобы записать видео до минуты"
        : "Голосовое: удерживайте кнопку, чтобы записать",
      { id: "chat-note-mode", duration: 2500 },
    );
  };

  const button = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 || active.current || pressed.current) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const { clientX: x, clientY: y } = e;
      pressed.current = { x, y, timer: window.setTimeout(() => begin(x, y), HOLD_MS) };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const r = active.current;
      if (!r || r.phase !== "hold") return;
      const dx = e.clientX - r.x;
      const g = holdGesture(dx, e.clientY - r.y);
      if (g === "cancel") {
        navigator.vibrate?.(30);
        void finish(false);
      } else if (g === "lock") {
        r.phase = "locked";
        r.skipClick = true;
        setRec({ mode: r.mode, phase: "locked", dx: 0 });
      } else setRec((v) => (v && v.phase === "hold" ? { ...v, dx: Math.min(0, dx) } : v));
    },
    onPointerUp: () => {
      if (pressed.current) {
        window.clearTimeout(pressed.current.timer);
        pressed.current = null;
        switchMode();
      } else if (active.current?.phase === "hold") void finish(true);
    },
    onPointerCancel: () => {
      if (pressed.current) {
        window.clearTimeout(pressed.current.timer);
        pressed.current = null;
      } else if (active.current?.phase === "hold") void finish(false);
    },
    onClick: (e: { detail: number }) => {
      const r = active.current;
      if (!r) {
        // Enter или пробел на кнопке — без указателя.
        if (e.detail === 0) switchMode();
        return;
      }
      if (r.phase !== "locked") return;
      if (r.skipClick) {
        r.skipClick = false;
        return;
      }
      void finish(true);
    },
  };

  return {
    supported,
    mode,
    rec,
    /** Секунд с начала записи (перечитывать при отрисовке — тик раз в 0,1 с). */
    elapsed: () => active.current?.recorder.elapsed() ?? 0,
    levels: () => active.current?.recorder.levels() ?? [],
    attachVideo: useCallback((el: HTMLVideoElement | null) => {
      const r = active.current;
      if (r?.mode === "round") r.recorder.attach(el);
    }, []),
    finish,
    button,
  };
}

export type NoteRecording = ReturnType<typeof useNoteRecording>;
