/**
 * Окно переписки в кэше — без сети и React. Окно бывает двух видов: с
 * последними сообщениями и «вокруг» старого (открыто из поиска, упоминания,
 * закрепа — `hasNewer`). Во втором после последнего загруженного есть ещё не
 * загруженные: новое сообщение туда не дописывается — иначе между ними и им
 * осталась бы невидимая дыра.
 */
import type { ChatMessage } from "./types";

/** Сколько сообщений в странице переписки. */
export const CHAT_PAGE = 50;

export type ChatWindow = {
  messages: ChatMessage[];
  /** Есть сообщения старше первого загруженного. */
  hasOlder: boolean;
  /** Есть сообщения новее последнего загруженного (окно открыто «вокруг»). */
  hasNewer: boolean;
};

/** Сообщение, ещё не принятое базой: id «local:<client_id>». */
export type LocalMessage = ChatMessage & { local: "sending" | "failed"; clientId: string };

export const isLocal = (m: ChatMessage): m is LocalMessage => m.id.startsWith("local:");

export function merge(list: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const bySeq = new Map(list.map((m) => [m.seq, m]));
  for (const m of incoming) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Принятые сообщения вытесняют свои черновики (по client_id). */
function dropSent(list: ChatMessage[], sent: ChatMessage[]): ChatMessage[] {
  const ids = new Set(sent.map((m) => m.client_id).filter(Boolean));
  if (ids.size === 0) return list;
  return list.filter((m) => !(isLocal(m) && ids.has(m.clientId)));
}

/** Номер последнего принятого базой сообщения окна. */
export const lastSeqOf = (w: ChatWindow): number =>
  w.messages.filter((m) => !isLocal(m)).at(-1)?.seq ?? 0;

/** Следующая страница после последнего загруженного: неполная — дальше ничего нет. */
export function withNewerPage(w: ChatWindow, page: ChatMessage[]): ChatWindow {
  return {
    ...w,
    messages: dropSent(merge(w.messages, page), page),
    hasNewer: page.length >= CHAT_PAGE,
  };
}

/**
 * Сообщения из ответов базы (правка, реакция, отправленное, последние 50 при
 * опросе). В окне «вокруг» — только то, что не дальше последнего
 * загруженного: остальное придёт своими страницами.
 */
export function withMessages(w: ChatWindow, incoming: ChatMessage[]): ChatWindow {
  const last = lastSeqOf(w);
  const fit = w.hasNewer ? incoming.filter((m) => m.seq <= last) : incoming;
  return { ...w, messages: dropSent(merge(w.messages, fit), incoming) };
}
