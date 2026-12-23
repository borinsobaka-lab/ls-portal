import { describe, expect, test } from "bun:test";

import type { ChatMessage } from "./types";
import { CHAT_PAGE, withMessages, withNewerPage, type ChatWindow } from "./window";

const msg = (seq: number, extra: Partial<ChatMessage> = {}) =>
  ({ id: `m${seq}`, seq, client_id: null, ...extra }) as ChatMessage;
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => msg(from + i));
const seqs = (w: ChatWindow) => w.messages.map((m) => m.seq);

describe("окно переписки", () => {
  const around: ChatWindow = { messages: range(76, 50), hasOlder: true, hasNewer: true };
  const latest: ChatWindow = { messages: range(100, 3), hasOlder: true, hasNewer: false };

  test("в окно «вокруг» новое сообщение не дописывается — дыры не остаётся", () => {
    const w = withMessages(around, [msg(901)]);
    expect(seqs(w)).toEqual(seqs(around));
    expect(w.hasNewer).toBe(true);
  });

  test("правка загруженного сообщения в окне «вокруг» видна", () => {
    const w = withMessages(around, [msg(80, { text: "новый" })]);
    expect(w.messages.find((m) => m.seq === 80)?.text).toBe("новый");
    expect(w.messages).toHaveLength(50);
  });

  test("черновик уходит, когда база приняла сообщение", () => {
    const local = msg(102.001, { id: "local:c1" });
    (local as unknown as { clientId: string }).clientId = "c1";
    const w = withMessages({ ...latest, messages: [...latest.messages, local] }, [
      msg(103, { client_id: "c1" }),
    ]);
    expect(seqs(w)).toEqual([100, 101, 102, 103]);
  });

  test("«новее ничего нет» — только после неполной страницы", () => {
    expect(withNewerPage(around, range(126, CHAT_PAGE)).hasNewer).toBe(true);
    const w = withNewerPage(around, range(126, 4));
    expect(w.hasNewer).toBe(false);
    expect(w.messages.at(-1)?.seq).toBe(129);
  });
});
