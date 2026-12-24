/**
 * Запись кружочка: фронтальная камера квадратом и микрофон (getUserMedia),
 * MediaRecorder с заданным битрейтом — сжатие идёт сразу, без пересжатия
 * после (lib/chats/round.ts). Первый кадр — картинкой 240 px: её показывает
 * лента, пока кружочек не включили. Камера гаснет сразу после записи.
 */
import { pickRoundMime, ROUND_AUDIO_BPS, ROUND_SIZE, ROUND_VIDEO_BPS } from "./round";
import { VOICE_MIN_SECONDS } from "./voice";
import { canRecordVoice, MicUnavailable, type NoteRecorder } from "./voice-recorder";

const POSTER_PX = 240;

export type RoundRecording = {
  blob: Blob;
  mime: string;
  duration: number;
  width: number;
  height: number;
  poster: Blob | null;
};

export type RoundRecorder = NoteRecorder<RoundRecording> & {
  /** Показать камеру в видео на экране; из него же берётся первый кадр. */
  attach: (video: HTMLVideoElement | null) => void;
};

/** Квадрат из середины кадра, WebP (Safari без WebP отдаёт PNG — тоже годится). */
async function grabPoster(video: HTMLVideoElement): Promise<Blob | null> {
  const side = Math.min(video.videoWidth, video.videoHeight);
  if (!side) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = POSTER_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(
    video,
    (video.videoWidth - side) / 2,
    (video.videoHeight - side) / 2,
    side,
    side,
    0,
    0,
    POSTER_PX,
    POSTER_PX,
  );
  return new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.75));
}

function cameraError(e: unknown): MicUnavailable {
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return new MicUnavailable(
      "Нет доступа к камере или микрофону — разрешите их в настройках браузера для портала",
    );
  if (name === "NotFoundError") return new MicUnavailable("Камера или микрофон не найдены");
  if (name === "NotReadableError")
    return new MicUnavailable("Камера занята другой программой — закройте её и попробуйте ещё раз");
  return new MicUnavailable("Не удалось включить камеру");
}

export function startRoundRecording(): RoundRecorder {
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let video: HTMLVideoElement | null = null;
  let poster: Promise<Blob | null> | null = null;
  let posterTimer = 0;
  let startedAt = 0;
  let stoppedAt = 0;
  let aborted = false;
  const chunks: Blob[] = [];

  const release = () => {
    window.clearTimeout(posterTimer);
    stream?.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
    stream = null;
  };
  const show = () => {
    if (!video || !stream || video.srcObject === stream) return;
    video.srcObject = stream;
    void video.play().catch(() => {});
  };
  const takePoster = () => {
    if (!poster && video?.videoWidth) poster = grabPoster(video).catch(() => null);
  };

  const ready = (async () => {
    if (!canRecordVoice()) throw new MicUnavailable("Браузер не умеет записывать видео");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: {
          facingMode: "user",
          width: { ideal: ROUND_SIZE },
          height: { ideal: ROUND_SIZE },
          aspectRatio: { ideal: 1 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
    } catch (e) {
      throw cameraError(e);
    }
    if (aborted) {
      release();
      return;
    }
    const mime = pickRoundMime((m) => MediaRecorder.isTypeSupported(m));
    try {
      recorder = new MediaRecorder(stream, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: ROUND_VIDEO_BPS,
        audioBitsPerSecond: ROUND_AUDIO_BPS,
      });
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.start(1000);
    } catch {
      release();
      throw new MicUnavailable("Браузер не умеет записывать видео");
    }
    startedAt = performance.now();
    show();
    // Самый первый кадр камеры бывает тёмным — берём чуть позже.
    posterTimer = window.setTimeout(takePoster, 600);
  })();

  const elapsed = () => (startedAt ? ((stoppedAt || performance.now()) - startedAt) / 1000 : 0);

  return {
    ready,
    levels: () => [],
    elapsed,
    attach: (el) => {
      video = el;
      show();
    },
    cancel: () => {
      aborted = true;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      release();
    },
    stop: async () => {
      aborted = true;
      await ready.catch(() => {});
      const rec = recorder;
      if (!rec) {
        release();
        return null;
      }
      stoppedAt = performance.now();
      takePoster();
      const settings = stream?.getVideoTracks()[0]?.getSettings();
      // Камеру отключили посреди записи — рекордер уже остановился сам,
      // записанное до этого не теряем.
      if (rec.state !== "inactive") {
        const done = new Promise<void>((resolve) => {
          rec.onstop = () => resolve();
        });
        rec.stop();
        await done;
      }
      release();
      const duration = elapsed();
      if (duration < VOICE_MIN_SECONDS || chunks.length === 0) return null;
      const mime = (rec.mimeType || chunks[0].type || "video/webm").split(";")[0];
      return {
        blob: new Blob(chunks, { type: mime }),
        mime,
        duration: Math.round(duration * 10) / 10,
        width: settings?.width ?? ROUND_SIZE,
        height: settings?.height ?? ROUND_SIZE,
        poster: await poster,
      };
    },
  };
}
