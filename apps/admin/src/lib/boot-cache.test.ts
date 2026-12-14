import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import {
  BOOT_CACHE_MAX_AGE_MS,
  clearBootCache,
  parseBootCache,
  restoreBootCache,
  saveBootCache,
} from "./boot-cache";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const KEYS = [["studios"], ["access", "me"]] as const;

function filled() {
  const qc = new QueryClient();
  qc.setQueryData(["studios"], [{ id: "s1" }]);
  qc.setQueryData(["access", "me"], { rights: ["kb.admin"] });
  return qc;
}

describe("копия прав и меню с прошлого открытия", () => {
  test("сохраняется и возвращается тому же человеку", () => {
    const store = memoryStore();
    expect(saveBootCache(filled(), "u1", KEYS, store)).toBe(true);
    const qc = new QueryClient();
    expect(restoreBootCache(qc, "u1", KEYS, store)).toBe(true);
    expect(qc.getQueryData(["studios"])).toEqual([{ id: "s1" }]);
    expect(qc.getQueryData(["access", "me"])).toEqual({ rights: ["kb.admin"] });
  });

  test("другому вошедшему не читается", () => {
    const store = memoryStore();
    saveBootCache(filled(), "u1", KEYS, store);
    const qc = new QueryClient();
    expect(restoreBootCache(qc, "u2", KEYS, store)).toBe(false);
    expect(qc.getQueryData(["studios"])).toBeUndefined();
  });

  test("неполная копия не сохраняется и не берётся", () => {
    const store = memoryStore();
    const partial = new QueryClient();
    partial.setQueryData(["studios"], []);
    expect(saveBootCache(partial, "u1", KEYS, store)).toBe(false);
    expect(store.data.size).toBe(0);

    saveBootCache(filled(), "u1", KEYS, store);
    const qc = new QueryClient();
    // В портале появился ещё один запрос каркаса — старая копия не годится.
    expect(restoreBootCache(qc, "u1", [...KEYS, ["new"]], store)).toBe(false);
    expect(qc.getQueryData(["studios"])).toBeUndefined();
  });

  test("уже загруженное копией не затирается", () => {
    const store = memoryStore();
    saveBootCache(filled(), "u1", KEYS, store);
    const qc = new QueryClient();
    qc.setQueryData(["studios"], [{ id: "fresh" }]);
    restoreBootCache(qc, "u1", KEYS, store);
    expect(qc.getQueryData(["studios"])).toEqual([{ id: "fresh" }]);
  });

  test("старая, чужого формата и битая копии отбрасываются", () => {
    const now = 1_000_000_000_000;
    const ok = JSON.stringify({ format: 1, userId: "u1", savedAt: now - 1000, entries: [] });
    expect(parseBootCache(ok, "u1", now)).not.toBeNull();
    const old = JSON.stringify({
      format: 1,
      userId: "u1",
      savedAt: now - BOOT_CACHE_MAX_AGE_MS - 1,
      entries: [],
    });
    expect(parseBootCache(old, "u1", now)).toBeNull();
    const other = JSON.stringify({ format: 2, userId: "u1", savedAt: now, entries: [] });
    expect(parseBootCache(other, "u1", now)).toBeNull();
    expect(parseBootCache("{не json", "u1", now)).toBeNull();
    expect(parseBootCache(null, "u1", now)).toBeNull();
  });

  test("выход стирает копию", () => {
    const store = memoryStore();
    saveBootCache(filled(), "u1", KEYS, store);
    clearBootCache(store);
    expect(restoreBootCache(new QueryClient(), "u1", KEYS, store)).toBe(false);
  });
});
