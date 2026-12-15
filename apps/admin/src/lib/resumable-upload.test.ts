import { describe, expect, test } from "bun:test";

import { createUrlSigner } from "./resumable-upload";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

function setup(over: { storage?: ReturnType<typeof memoryStorage> | null; clock?: { t: number } }) {
  const calls: { bucket: string; paths: string[] }[] = [];
  const clock = over.clock ?? { t: 1_000_000 };
  let n = 0;
  const signer = createUrlSigner({
    storage: over.storage === undefined ? memoryStorage() : over.storage,
    now: () => clock.t,
    delayMs: 1,
    signMany: async (bucket, paths) => {
      calls.push({ bucket, paths });
      n += 1;
      return paths.map((p) => (p.startsWith("missing") ? null : `https://s/${bucket}/${p}?t=${n}`));
    },
    signDownload: async (bucket, path, download) =>
      `https://s/${bucket}/${path}?download=${download}`,
  });
  return { signer, calls, clock };
}

describe("createUrlSigner", () => {
  test("одновременные вызовы одного бакета — один запрос, одинаковые пути — один раз", async () => {
    const { signer, calls } = setup({});
    const urls = await Promise.all([
      signer.sign("chat-files", "a/1.png"),
      signer.sign("chat-files", "a/2.png"),
      signer.sign("chat-files", "a/1.png"),
      signer.sign("task-files", "t/1.png"),
    ]);
    expect(calls).toEqual([
      { bucket: "chat-files", paths: ["a/1.png", "a/2.png"] },
      { bucket: "task-files", paths: ["t/1.png"] },
    ]);
    expect(urls[0]).toBe(urls[2]);
    expect(urls[1]).toContain("a/2.png");
    // Повтор — из памяти, без запроса.
    expect(await signer.sign("chat-files", "a/1.png")).toBe(urls[0]);
    expect(calls.length).toBe(2);
  });

  test("нет файла — ошибка только у него", async () => {
    const { signer } = setup({});
    const ok = signer.sign("chat-files", "a/1.png");
    const bad = signer.sign("chat-files", "missing/1.png");
    expect(await ok).toContain("a/1.png");
    expect(bad).rejects.toThrow("Файл недоступен");
  });

  test("ссылка переживает перезагрузку и берётся, пока ей жить больше 10 минут", async () => {
    const storage = memoryStorage();
    const clock = { t: 1_000_000 };
    const first = setup({ storage, clock });
    first.signer.setOwner("u1");
    const url = await first.signer.sign("chat-files", "a/1.png");
    await sleep(5);
    expect(storage.data.size).toBe(1);

    const second = setup({ storage, clock });
    second.signer.setOwner("u1");
    expect(await second.signer.sign("chat-files", "a/1.png")).toBe(url);
    expect(second.calls.length).toBe(0);
    expect(second.signer.expiresAt("chat-files", "a/1.png")).toBe(1_000_000 + 3600_000);

    // Осталось меньше 10 минут — подписываем заново.
    clock.t += 51 * 60_000;
    const third = setup({ storage, clock });
    third.signer.setOwner("u1");
    await third.signer.sign("chat-files", "a/1.png");
    expect(third.calls.length).toBe(1);
  });

  test("другой человек и выход стирают сохранённое", async () => {
    const storage = memoryStorage();
    const a = setup({ storage });
    a.signer.setOwner("u1");
    await a.signer.sign("chat-files", "a/1.png");
    await sleep(5);

    const b = setup({ storage });
    b.signer.setOwner("u2");
    await b.signer.sign("chat-files", "a/1.png");
    expect(b.calls.length).toBe(1);
    await sleep(5);
    b.signer.setOwner(null);
    expect(storage.data.size).toBe(0);
  });

  test("ссылки «скачать» не сохраняются, испорченное хранилище не мешает", async () => {
    const storage = memoryStorage({ portal_signed_urls: "{не json" });
    const { signer } = setup({ storage });
    signer.setOwner("u1");
    expect(await signer.sign("chat-files", "a/1.png", "Файл.png")).toContain("download=");
    await sleep(5);
    // Мусор убран, ссылка «скачать» на устройство не попала.
    expect(storage.data.size).toBe(0);

    const broken = {
      getItem: () => {
        throw new Error("закрыто");
      },
      setItem: () => {
        throw new Error("закрыто");
      },
      removeItem: () => {},
    };
    const calls: string[][] = [];
    const s2 = createUrlSigner({
      storage: broken,
      delayMs: 1,
      signMany: async (_b, paths) => {
        calls.push(paths);
        return paths.map((p) => `u/${p}`);
      },
      signDownload: async () => "d",
    });
    expect(await s2.sign("chat-files", "x")).toBe("u/x");
  });
});
