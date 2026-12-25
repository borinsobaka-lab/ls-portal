import { describe, expect, test } from "bun:test";

import { agentErrorText, clientGuides, connectionState, keySnippets, KEY_TERMS } from "./view";

const URL_ = "https://portal.example.com/api/mcp";

describe("подключения ИИ-агентов", () => {
  test("состояние: работает, срок истёк, отключено", () => {
    const now = new Date("2026-12-25T10:00:00Z");
    expect(connectionState({ active: true, expires_at: null }, now)).toBe("active");
    expect(connectionState({ active: false, expires_at: "2026-12-24T10:00:00Z" }, now)).toBe(
      "expired",
    );
    expect(connectionState({ active: false, expires_at: "2027-01-01T00:00:00Z" }, now)).toBe("off");
    expect(connectionState({ active: false, expires_at: null }, now)).toBe("off");
  });

  test("инструкции клиентов содержат адрес сервера", () => {
    const guides = clientGuides(URL_);
    expect(guides.map((g) => g.key)).toEqual([
      "claude",
      "chatgpt",
      "alice",
      "gigacowork",
      "claude-code",
      "cursor",
      "other",
    ]);
    for (const g of guides) {
      expect(g.steps.some((s) => s.copy?.includes(URL_))).toBe(true);
    }
    const code = guides.find((g) => g.key === "claude-code")!;
    expect(code.steps[0].copy).toBe(`claude mcp add --transport http ladyfitpro ${URL_}`);
    const cursor = JSON.parse(guides.find((g) => g.key === "cursor")!.steps[0].copy!);
    expect(cursor.mcpServers.ladyfitpro.url).toBe(URL_);
  });

  test("Алиса и ГигаКоворк входят по ключу", () => {
    for (const key of ["alice", "gigacowork"] as const) {
      const guide = clientGuides(URL_).find((g) => g.key === key)!;
      expect(guide.needsKey).toBe(true);
      expect(guide.steps.some((s) => s.text.includes("«Создать ключ»"))).toBe(true);
    }
  });

  test("подключение ключом: заголовок Authorization", () => {
    const [cli, file] = keySnippets(URL_, "lfpk_abc");
    expect(cli.text).toContain('--header "Authorization: Bearer lfpk_abc"');
    expect(JSON.parse(file.text).mcpServers.ladyfitpro.headers.Authorization).toBe(
      "Bearer lfpk_abc",
    );
  });

  test("сроки ключа и тексты ошибок", () => {
    expect(KEY_TERMS.find((t) => t.value === "none")?.days).toBeNull();
    expect(agentErrorText(new Error("mcp_no_sections"))).toBe("Выберите хотя бы один раздел");
    expect(agentErrorText(new Error("mcp_not_configured"))).toContain("не настроено");
    expect(agentErrorText(new Error("что-то"))).toBe("что-то");
  });
});
