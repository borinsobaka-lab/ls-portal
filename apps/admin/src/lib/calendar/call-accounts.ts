/**
 * Внешние сервисы звонка события — Zoom и Яндекс Телемост: одинаково
 * подключаются (свой аккаунт, один раз) и одинаково выглядят в форме события и
 * на странице «Интеграция». Новый сервис — ещё одна запись здесь.
 */
import {
  telemostAccountQuery,
  telemostConfigQuery,
  zoomAccountQuery,
  zoomConfigQuery,
} from "./data";
import { TELEMOST_CHANNEL, TELEMOST_RESULT_TEXT } from "./telemost";
import { disconnectTelemost, startTelemostConnect, syncEventTelemost } from "./telemost.functions";
import type { CalEvent, CallProvider, EventMeeting } from "./types";
import { ZOOM_CHANNEL, ZOOM_RESULT_TEXT } from "./zoom";
import { disconnectZoom, startZoomConnect, syncEventZoom } from "./zoom.functions";

export type ExternalProvider = Exclude<CallProvider, "meet">;

export const CALL_ACCOUNTS = {
  zoom: {
    config: zoomConfigQuery,
    account: zoomAccountQuery,
    channel: ZOOM_CHANNEL,
    resultText: ZOOM_RESULT_TEXT,
    start: (popup: boolean) => startZoomConnect({ data: { popup } }),
    disconnect: () => disconnectZoom(),
    sync: (eventId: string) => syncEventZoom({ data: { eventId } }),
    /** «Нужно один раз войти в …». */
    login: "Zoom",
    /** «Встреча в … создаётся». */
    where: "Zoom",
    about: "Звонок в событии — в вашем Zoom: портал сам создаёт, переносит и удаляет встречу.",
    keepsAfterDisconnect:
      "ссылки будут работать, но портал больше не сможет переносить и удалять их в Zoom",
  },
  telemost: {
    config: telemostConfigQuery,
    account: telemostAccountQuery,
    channel: TELEMOST_CHANNEL,
    resultText: TELEMOST_RESULT_TEXT,
    start: (popup: boolean) => startTelemostConnect({ data: { popup } }),
    disconnect: () => disconnectTelemost(),
    sync: (eventId: string) => syncEventTelemost({ data: { eventId } }),
    login: "Яндекс",
    where: "Телемосте",
    about:
      "Звонок в событии — в вашем Телемосте: портал сам создаёт ссылку. Нужен аккаунт организации в Яндекс 360.",
    keepsAfterDisconnect: "ссылки будут работать и дальше",
  },
} as const;

/** Встреча события в Zoom или Телемосте; null — звонок в портале или выключен. */
export const eventMeeting = (e: CalEvent): EventMeeting | null =>
  e.call_provider === "zoom" ? e.zoom : e.call_provider === "telemost" ? e.telemost : null;
