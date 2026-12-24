import { describe, expect, test } from "bun:test";

import {
  authorizationRedirect,
  authorizationServerMetadata,
  grantedScope,
  isClientMetadataUrl,
  isPrivateHost,
  isPrivateIp,
  parseAuthorizeRequest,
  parseClientMetadata,
  parseRegistration,
  protectedResourceMetadata,
  redirectUriAllowed,
  requestedAccess,
  resourceMatches,
  validChallenge,
  validRedirectUri,
  wwwAuthenticate,
} from "./oauth";

const ORIGIN = "https://portal.example.com";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("OAuth сервера MCP", () => {
  test("метаданные: ресурс, сервер авторизации, PKCE S256, публичные клиенты", () => {
    const resource = protectedResourceMetadata(ORIGIN);
    expect(resource.resource).toBe(`${ORIGIN}/api/mcp`);
    expect(resource.authorization_servers).toEqual([ORIGIN]);
    const server = authorizationServerMetadata(ORIGIN);
    expect(server.issuer).toBe(ORIGIN);
    expect(server.authorization_endpoint).toBe(`${ORIGIN}/oauth/authorize`);
    expect(server.token_endpoint).toBe(`${ORIGIN}/api/oauth/token`);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(server.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });

  test("WWW-Authenticate ведёт клиента к метаданным", () => {
    const plain = wwwAuthenticate(ORIGIN, false);
    expect(plain).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource`);
    expect(plain).not.toContain("invalid_token");
    expect(wwwAuthenticate(ORIGIN, true)).toContain('error="invalid_token"');
  });

  test("адрес возврата: https, loopback или схема приложения; без фрагмента и опасных схем", () => {
    expect(validRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(validRedirectUri("http://localhost:33418/callback")).toBe(true);
    expect(validRedirectUri("http://127.0.0.1/cb")).toBe(true);
    expect(validRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(validRedirectUri("http://evil.example.com/cb")).toBe(false);
    expect(validRedirectUri("https://a.example.com/cb#frag")).toBe(false);
    expect(validRedirectUri("https://user:pass@a.example.com/cb")).toBe(false);
    expect(validRedirectUri("javascript:alert(1)")).toBe(false);
    expect(validRedirectUri("data:text/html,x")).toBe(false);
    expect(validRedirectUri("file:///etc/passwd")).toBe(false);
    expect(validRedirectUri("")).toBe(false);
    expect(validRedirectUri("https://a.example.com/c b")).toBe(false);
  });

  test("адрес возврата клиента: точное совпадение, у loopback порт любой", () => {
    const registered = ["https://app.example.com/cb", "http://localhost/callback"];
    expect(redirectUriAllowed(registered, "https://app.example.com/cb")).toBe(true);
    expect(redirectUriAllowed(registered, "https://app.example.com/cb?x=1")).toBe(false);
    expect(redirectUriAllowed(registered, "https://app.example.com.evil.io/cb")).toBe(false);
    expect(redirectUriAllowed(registered, "http://127.0.0.1:51234/callback")).toBe(true);
    expect(redirectUriAllowed(registered, "http://localhost:51234/other")).toBe(false);
    expect(redirectUriAllowed(["https://app.example.com/cb"], "http://localhost:1/cb")).toBe(false);
  });

  test("возврат в клиент: параметры добавляются к его адресу", () => {
    const url = new URL(
      authorizationRedirect("https://app.example.com/cb?keep=1", {
        code: "lfpac_x",
        state: "s 1",
        iss: ORIGIN,
      }),
    );
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.get("code")).toBe("lfpac_x");
    expect(url.searchParams.get("state")).toBe("s 1");
    expect(url.searchParams.get("iss")).toBe(ORIGIN);
  });

  test("клиент по адресу документа: только https с путём, не внутренние адреса", () => {
    expect(isClientMetadataUrl("https://claude.ai/oauth/client.json")).toBe(true);
    expect(isClientMetadataUrl("https://claude.ai")).toBe(false);
    expect(isClientMetadataUrl("http://claude.ai/client.json")).toBe(false);
    expect(isClientMetadataUrl("lfpc_abc")).toBe(false);
    expect(isPrivateHost("localhost")).toBe(true);
    expect(isPrivateHost("supabase-kong")).toBe(true);
    expect(isPrivateHost("claude.ai")).toBe(false);
    for (const ip of [
      "10.0.0.5",
      "127.0.0.1",
      "169.254.169.254",
      "192.168.1.1",
      "172.16.0.1",
      "::1",
      "fd00::1",
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
    expect(isPrivateIp("8.8.8.8")).toBe(false);
  });

  test("документ клиента: client_id — его адрес, нужны адреса возврата, секрет не принимаем", () => {
    const url = "https://app.example.com/client.json";
    const ok = parseClientMetadata(url, {
      client_id: url,
      client_name: "  Мой   агент ",
      redirect_uris: ["https://app.example.com/cb"],
    });
    expect(ok).toMatchObject({ redirect_uris: ["https://app.example.com/cb"] });
    expect(
      typeof parseClientMetadata(url, { client_id: "https://other/x.json", redirect_uris: [] }),
    ).toBe("string");
    expect(
      typeof parseClientMetadata(url, { client_id: url, redirect_uris: ["http://evil.io/cb"] }),
    ).toBe("string");
    expect(
      typeof parseClientMetadata(url, {
        client_id: url,
        redirect_uris: ["https://app.example.com/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    ).toBe("string");
  });

  test("динамическая регистрация: ошибки по RFC 7591", () => {
    expect(parseRegistration(null)).toMatchObject({ error: "invalid_client_metadata" });
    expect(parseRegistration({ redirect_uris: ["javascript:alert(1)"] })).toMatchObject({
      error: "invalid_redirect_uri",
    });
    expect(
      parseRegistration({ redirect_uris: ["http://localhost:1/cb"], client_name: "Claude Code" }),
    ).toMatchObject({ name: "Claude Code", redirect_uris: ["http://localhost:1/cb"] });
  });

  test("запрос авторизации: только code и PKCE S256", () => {
    const base = {
      client_id: "lfpc_1",
      redirect_uri: "https://app.example.com/cb",
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
    };
    expect(parseAuthorizeRequest(base)).toMatchObject({ client_id: "lfpc_1", state: null });
    expect(typeof parseAuthorizeRequest({ ...base, response_type: "token" })).toBe("string");
    expect(typeof parseAuthorizeRequest({ ...base, code_challenge_method: "plain" })).toBe(
      "string",
    );
    expect(typeof parseAuthorizeRequest({ ...base, code_challenge_method: undefined })).toBe(
      "string",
    );
    expect(typeof parseAuthorizeRequest({ ...base, code_challenge: "short" })).toBe("string");
    expect(typeof parseAuthorizeRequest({ ...base, client_id: "" })).toBe("string");
    expect(validChallenge(CHALLENGE)).toBe(true);
    expect(validChallenge(CHALLENGE + "=")).toBe(false);
  });

  test("ресурс и scope", () => {
    expect(resourceMatches(null, ORIGIN)).toBe(true);
    expect(resourceMatches(`${ORIGIN}/api/mcp/`, ORIGIN)).toBe(true);
    expect(resourceMatches(ORIGIN, ORIGIN)).toBe(true);
    expect(resourceMatches("https://other.example.com/api/mcp", ORIGIN)).toBe(false);
    expect(requestedAccess("tasks chats")).toEqual({ sections: ["tasks", "chats"], write: false });
    expect(requestedAccess("chats write unknown")).toEqual({ sections: ["chats"], write: true });
    expect(requestedAccess(null).sections.length).toBe(8);
    expect(grantedScope(["tasks", "kb"], true)).toBe("tasks kb write");
    expect(grantedScope(["tasks"], false)).toBe("tasks");
  });
});
