// 테스트 공용: PGlite 의 PostgreSQL 엔진, 모의 OAuth 제공자, 가짜 AI 로 앱을 띄워요.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { createAccounts } from "../src/accounts.js";
import { createApp } from "../src/app.js";
import { createSocialAuth, providerUnlink } from "../src/auth.js";

export const providers = ["google", "kakao", "naver"];
export const credentials = Object.fromEntries(providers.map((p) => [p, { clientId: "test-" + p, clientSecret: "test-secret" }]));
export const originGoogle = "https://accounts.google.com";
export const adminEmail = "admin@example.test";
export const secret = "test-only-auth-secret".repeat(3);
export const photos = {
  images: [{ mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR64AAAAASUVORK5CYII=" }],
};
export const baseMigration = new URL("../supabase/migrations/20261204000000_fridge_social.sql", import.meta.url);
export const aiMigration = new URL("../supabase/migrations/20261205050000_fridge_ai_controls.sql", import.meta.url);
export const shareMigration = new URL("../supabase/migrations/20261205120000_fridge_share.sql", import.meta.url);

export async function fixture(t, { mock = false, globalLimit = 3, stream: customStream } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(baseMigration, "utf8"));
  await db.exec(await readFile(aiMigration, "utf8"));
  await db.exec(await readFile(shareMigration, "utf8"));
  let unlinkBlocked = false;
  const unlinks = [];
  const unlink = providerUnlink({ ...credentials, kakao: { adminKey: "test-admin-key" } }, async (url, request) => {
    unlinks.push(new URL(url).pathname);
    if (unlinkBlocked) return new Response(null, { status: 503 });
    if (url.includes("kakao.com")) assert.equal(request.body.get("target_id"), "123");
    else assert.equal(request.body.get("token"), "naver-refresh");
    return new Response(null);
  });
  const accounts = createAccounts(db, "test-only-identity-secret", { userLimit: 2, globalLimit, unlink });
  const codes = new Map();
  function json(data) { return Response.json(data); }
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const fetchProvider = async (url, options) => {
    const { hostname, pathname } = new URL(url);
    if (pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: originGoogle, authorization_endpoint: originGoogle + "/authorize",
        token_endpoint: originGoogle + "/token", userinfo_endpoint: originGoogle + "/userinfo", code_challenge_methods_supported: ["S256"],
      });
    }
    if (pathname.endsWith("/token")) {
      const code = options.body.get("code");
      const start = codes.get(code);
      assert.ok(start, "mock callback must use a known authorization code");
      codes.delete(code);
      if (hostname === "nid.naver.com") {
        assert.equal(options.body.get("state"), start.searchParams.get("state"));
        assert.equal(options.body.get("client_id"), "test-naver");
        assert.equal(options.body.get("client_secret"), "test-secret");
      }
      const tokens = { access_token: code, token_type: "Bearer", expires_in: "3600" };
      if (hostname === "nid.naver.com") tokens.refresh_token = "naver-refresh";
      if (hostname === "accounts.google.com") {
        assert.ok(options.body.get("code_verifier"));
        const iat = Math.floor(Date.now() / 1000);
        tokens.id_token = b64({ alg: "RS256" }) + "." + b64({
          iss: originGoogle, aud: "test-google", sub: code === "same-unverified" ? "verified" : code, iat, exp: iat + 3600,
          nonce: start.searchParams.get("nonce"), name: "관리자", email: adminEmail, email_verified: code === "verified",
        }) + ".dGVzdA";
      }
      return json(tokens);
    }
    if (hostname === "kapi.kakao.com") return json({ id: 123, kakao_account: { profile: { nickname: "카카오 사용자" }, email: adminEmail } });
    if (hostname === "openapi.naver.com") return json({ response: { id: "naver-subject", nickname: "네이버 사용자", email: adminEmail } });
    throw new Error("Unexpected mocked provider request");
  };

  let app;
  let calls = 0;
  let afterAttempt;
  const server = http.createServer((req, res) => app(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const auth = createSocialAuth({ origin, secret, credentials, accounts, adminEmail, fetchProvider });
  const stream = (params) => {
    calls++;
    const input = params.messages[0].content;
    const payload = input[0].type === "image" ? { ingredients: [] } : {
      days: JSON.parse(input[0].text).dates.map((date) => ({
        date,
        meals: [{
          name: input.length === 1 ? "땅콩 두부조림" : "두부조림",
          steps: ["끓여요."], usedIngredients: ["두부"], missingIngredients: [], cookMinutes: 15,
        }],
      })),
      notes: "",
    };
    return { finalMessage: async () => {
      await afterAttempt?.();
      return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(payload) }] };
    } };
  };
  app = createApp({ social: { auth, accounts }, mock, client: { beta: { messages: { stream: customStream ?? stream } } } });

  function browser() {
    const jar = new Map();
    return {
      cookies: jar,
      async request(path, { method = "GET", body, accountId, requestOrigin = origin } = {}) {
        const headers = { cookie: [...jar].map(([key, val]) => key + "=" + val).join("; ") };
        if (method === "POST") headers.origin = requestOrigin;
        if (accountId) headers["X-Fridge-Account"] = accountId;
        if (body && !(body instanceof URLSearchParams)) {
          headers["Content-Type"] = "application/json";
          body = JSON.stringify(body);
        }
        const response = await fetch(origin + path, { headers, method, body, redirect: "manual" });
        for (const cookie of response.headers.getSetCookie()) {
          const [key, ...parts] = cookie.split(";")[0].split("=");
          const value = parts.join("=");
          if (value) jar.set(key, value);
          else jar.delete(key);
        }
        return response;
      },
      async signin(provider, code, invalidState = false) {
        const { csrfToken } = await (await this.request("/auth/csrf")).json();
        const start = await this.request("/auth/signin/" + provider, { method: "POST", body: new URLSearchParams({ csrfToken }) });
        const redirect = new URL((await start.json()).url);
        assert.equal(redirect.searchParams.get("redirect_uri"), origin + "/auth/callback/" + provider);
        assert.ok(redirect.searchParams.get("state"));
        assert.equal(redirect.searchParams.get("scope"), { google: "openid email profile", kakao: "profile_nickname", naver: "" }[provider]);
        codes.set(code, redirect);
        const search = new URLSearchParams({ code, state: invalidState ? "incorrect" : redirect.searchParams.get("state") });
        const callback = await this.request(`/auth/callback/${provider}?${search}`);
        assert.equal(callback.headers.get("location"), origin + (invalidState ? "/?error=Configuration" : "/"));
        return (await this.request("/api/status")).json();
      },
    };
  }
  return {
    browser, accounts, db, calls: () => calls, unlinks,
    failUnlink: () => { unlinkBlocked = true; },
    onAttempt: (callback) => { afterAttempt = callback; },
  };
}

