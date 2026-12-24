/** Одновременно звучит одно сообщение: голосовое или кружочек. */
let playing: HTMLMediaElement | null = null;

export function claimPlayback(el: HTMLMediaElement) {
  if (playing && playing !== el) playing.pause();
  playing = el;
}

/** Доиграло или ушло с экрана (`stop` — заодно остановить). */
export function releasePlayback(el: HTMLMediaElement, stop = false) {
  if (playing !== el) return;
  if (stop) el.pause();
  playing = null;
}

/** Начали запись — то, что звучит, на паузу. */
export function pausePlayback() {
  playing?.pause();
}
