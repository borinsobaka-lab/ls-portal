import { describe, expect, test } from "bun:test";

import {
  decodeHeaderValue,
  handleMcpMessage,
  MODERN_VERSION,
  pickEra,
  RPC,
  type McpHost,
} from "./protocol";

const calls: { name: string; args: Record<string, unknown> }[] = [];
const host: McpHost = {
  name: "ladyfitpro",
  title: "LadyFitPro",
  version: "1.0",
  instructions: "Портал",
  listTools: () => [
    {
      name: "portal_me",
      title: "Кто я",
      description: "Сотрудник",
      inputSchema: { type: "object", properties: {} },
      annotations: {
        title: "Кто я",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
  ],
  async callTool(name, args) {
    calls.push({ name, args });
    if (name === "portal_me") return { text: '{"name":"Анна"}', isError: false };
    if (name === "tasks_delete") return { text: "Нет прав", isError: true };
    return null;
  },
};

const modern = { version: MODERN_VERSION };
const req = (method: string, params?: unknown, id: number | string = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});
const result = (reply: { body: Record<string, unknown> | null }) =>
  reply.body?.result as Record<string, unknown>;
const error = (reply: { body: Record<string, unknown> | null }) =>
  reply.body?.error as { code: number; message: string; data?: unknown };

describe("протокол MCP", () => {
  test("прежние ревизии: initialize отвечает версией клиента, незнакомой — последней прежней", async () => {
    const a = await handleMcpMessage(
      req("initialize", { protocolVersion: "2025-06-18" }),
      {},
      host,
    );
    expect(a.status).toBe(200);
    expect(result(a).protocolVersion).toBe("2025-06-18");
    expect(result(a).serverInfo).toEqual({
      name: "ladyfitpro",
      title: "LadyFitPro",
      version: "1.0",
    });
    expect(result(a).resultType).toBeUndefined();
    const b = await handleMcpMessage(
      req("initialize", { protocolVersion: "1999-01-01" }),
      {},
      host,
    );
    expect(result(b).protocolVersion).toBe("2025-11-25");
  });

  test("ревизия без сессий: server/discover и resultType", async () => {
    const r = await handleMcpMessage(req("server/discover"), modern, host);
    expect(r.status).toBe(200);
    expect(result(r).resultType).toBe("complete");
    expect(result(r).supportedVersions).toContain(MODERN_VERSION);
    expect(result(r).cacheScope).toBe("private");
  });

  test("незнакомая версия — ошибка со списком поддерживаемых", async () => {
    const r = await handleMcpMessage(req("tools/list"), { version: "2030-01-01" }, host);
    expect(r.status).toBe(400);
    expect(error(r).code).toBe(RPC.unsupportedVersion);
    expect(pickEra("tools/list", {}, { version: "2030-01-01" })).toBe("2030-01-01");
    expect(pickEra("tools/list", {}, {})).toEqual({ modern: false, version: "2025-03-26" });
  });

  test("tools/list: список личный — кэш только у клиента", async () => {
    const m = await handleMcpMessage(req("tools/list"), modern, host);
    expect((result(m).tools as unknown[]).length).toBe(1);
    expect(result(m).cacheScope).toBe("private");
    const l = await handleMcpMessage(req("tools/list"), { version: "2025-11-25" }, host);
    expect(result(l).ttlMs).toBeUndefined();
  });

  test("tools/call: ответ инструмента, его ошибка — isError, а не ошибка протокола", async () => {
    calls.length = 0;
    const ok = await handleMcpMessage(req("tools/call", { name: "portal_me" }), modern, host);
    expect(result(ok)).toMatchObject({
      content: [{ type: "text", text: '{"name":"Анна"}' }],
      isError: false,
    });
    expect(calls).toEqual([{ name: "portal_me", args: {} }]);
    const refused = await handleMcpMessage(
      req("tools/call", { name: "tasks_delete", arguments: { task: 5 } }),
      modern,
      host,
    );
    expect(refused.status).toBe(200);
    expect(result(refused).isError).toBe(true);
  });

  test("tools/call: нет инструмента, не те параметры", async () => {
    const unknown = await handleMcpMessage(req("tools/call", { name: "nope" }), modern, host);
    expect(unknown.status).toBe(400);
    expect(error(unknown).code).toBe(RPC.invalidParams);
    const legacy = await handleMcpMessage(req("tools/call", { name: "nope" }), {}, host);
    expect(legacy.status).toBe(200);
    expect(error(legacy).message).toContain("nope");
    const bad = await handleMcpMessage(
      req("tools/call", { name: "portal_me", arguments: [1] }),
      modern,
      host,
    );
    expect(error(bad).code).toBe(RPC.invalidParams);
    const noName = await handleMcpMessage(req("tools/call", {}), modern, host);
    expect(error(noName).code).toBe(RPC.invalidParams);
  });

  test("заголовки, расходящиеся с телом, — отказ", async () => {
    const method = await handleMcpMessage(
      req("tools/list"),
      { ...modern, method: "tools/call" },
      host,
    );
    expect(error(method).code).toBe(RPC.headerMismatch);
    const name = await handleMcpMessage(
      req("tools/call", { name: "portal_me" }),
      { ...modern, name: "tasks_delete" },
      host,
    );
    expect(error(name).code).toBe(RPC.headerMismatch);
    const meta = await handleMcpMessage(
      req("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2025-11-25" } }),
      modern,
      host,
    );
    expect(error(meta).code).toBe(RPC.headerMismatch);
    expect(decodeHeaderValue("=?base64?0LfQsNC00LDRh9C4?=")).toBe("задачи");
    expect(decodeHeaderValue(" portal_me ")).toBe("portal_me");
  });

  test("уведомления и ответы клиента принимаются молча; мусор — 400", async () => {
    expect(
      await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, {}, host),
    ).toEqual({ status: 202, body: null });
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: 1, result: {} }, {}, host)).toEqual({
      status: 202,
      body: null,
    });
    expect((await handleMcpMessage(undefined, {}, host)).status).toBe(400);
    expect((await handleMcpMessage([req("ping")], {}, host)).status).toBe(400);
    expect((await handleMcpMessage({ id: 1, method: "ping" }, {}, host)).status).toBe(400);
  });

  test("ping, пустые ресурсы и подсказки, незнакомый метод", async () => {
    expect(result(await handleMcpMessage(req("ping"), {}, host))).toEqual({});
    expect(result(await handleMcpMessage(req("resources/list"), {}, host))).toEqual({
      resources: [],
    });
    expect(result(await handleMcpMessage(req("prompts/list"), {}, host))).toEqual({ prompts: [] });
    const legacy = await handleMcpMessage(req("sampling/createMessage"), {}, host);
    expect(legacy.status).toBe(200);
    expect(error(legacy).code).toBe(RPC.methodNotFound);
    expect((await handleMcpMessage(req("sampling/createMessage"), modern, host)).status).toBe(404);
  });
});
