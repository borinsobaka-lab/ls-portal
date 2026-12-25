import { createHash, createHmac } from "node:crypto";

import { describe, expect, test } from "bun:test";

import { signUserJwt } from "./jwt.server";
import {
  effectiveSections,
  isMcpSection,
  MCP_SECTIONS,
  openSections,
  sectionOpen,
} from "./sections";
import { looksLikeToken, newClientId, newToken, tokenHash, verifyPkce } from "./tokens.server";

describe("разделы подключения", () => {
  test("тестовые разделы — по праву preview, «Управление» — по любому праву управления", () => {
    expect(openSections([])).toEqual(["kb", "academy", "company", "notifications"]);
    expect(sectionOpen("tasks", ["preview.tasks"])).toBe(true);
    expect(sectionOpen("chats", ["preview.tasks"])).toBe(false);
    expect(sectionOpen("manage", ["audit.view"])).toBe(true);
    expect(sectionOpen("manage", ["preview.tasks", "mcp.use"])).toBe(false);
    expect(
      openSections(["portal.admin", "preview.tasks", "preview.chats", "preview.calendar"]),
    ).toEqual([...MCP_SECTIONS]);
  });

  test("действуют выбранные и открытые сейчас: сняли право — раздел у агента пропал", () => {
    expect(effectiveSections(["tasks", "kb", "manage"], ["preview.tasks"])).toEqual([
      "tasks",
      "kb",
    ]);
    expect(effectiveSections(["tasks", "kb"], [])).toEqual(["kb"]);
    expect(effectiveSections(["salary"], ["portal.admin"])).toEqual([]);
    expect(isMcpSection("kb")).toBe(true);
    expect(isMcpSection("core")).toBe(false);
  });
});

describe("токены MCP", () => {
  test("вид токена и хэш: в базе — только SHA-256", () => {
    const kinds = { access: "lfpat_", refresh: "lfprt_", key: "lfpk_", code: "lfpac_" } as const;
    for (const [kind, prefix] of Object.entries(kinds)) {
      const token = newToken(kind as keyof typeof kinds);
      expect(token.startsWith(prefix)).toBe(true);
      expect(looksLikeToken(token)).toBe(true);
      expect(newToken(kind as keyof typeof kinds)).not.toBe(token);
      expect(tokenHash(token)).toBe(createHash("sha256").update(token).digest("hex"));
    }
    expect(looksLikeToken("eyJhbGciOiJIUzI1NiJ9.e30.x")).toBe(false);
    expect(looksLikeToken("lfpk_short")).toBe(false);
    expect(looksLikeToken("lfpk_" + "a".repeat(43) + "; drop")).toBe(false);
    expect(newClientId()).toMatch(/^lfpc_[A-Za-z0-9_-]{22}$/);
  });

  test("PKCE S256 — пример RFC 7636", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(verifyPkce(verifier, challenge)).toBe(true);
    expect(verifyPkce(verifier + "x", challenge)).toBe(false);
    expect(verifyPkce("short", challenge)).toBe(false);
    expect(verifyPkce(challenge, challenge)).toBe(false);
  });

  test("токен базы на сотрудника: роль authenticated, две минуты, подпись секретом", () => {
    const now = 1_800_000_000_000;
    const jwt = signUserJwt("secret-для-теста", "user-1", "conn-1", now);
    const [header, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "HS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({
      iss: "supabase",
      aud: "authenticated",
      role: "authenticated",
      sub: "user-1",
      iat: now / 1000,
      exp: now / 1000 + 300,
      mcp_connection: "conn-1",
    });
    expect(signature).toBe(
      createHmac("sha256", "secret-для-теста").update(`${header}.${payload}`).digest("base64url"),
    );
    expect(signUserJwt("другой", "user-1", "conn-1", now)).not.toBe(jwt);
  });
});
