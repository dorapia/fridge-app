import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createAccounts } from "../src/accounts.js";
import { createApp } from "../src/app.js";
import { configureSocial, createSocialAuth, providerUnlink } from "../src/auth.js";
import { localDay } from "../src/dates.js";
import { SECURITY_HEADERS } from "../src/headers.js";

const providers = ["google", "kakao", "naver"];
const credentials = Object.fromEntries(providers.map((p) => [p, { clientId: "test-" + p, clientSecret: "test-secret" }]));
const originGoogle = "https://accounts.google.com";
const adminEmail = "admin@example.test";
const secret = "test-only-auth-secret".repeat(3);

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../supabase/migrations/20261204000000_fridge_social.sql", import.meta.url), "utf8"));
  let unlinkBlocked = false;
  const unlinks = [];
  const unlink = providerUnlink({ ...credentials, kakao: { adminKey: "test-admin-key" } }, async (url, request) => {
    unlinks.push(new URL(url).pathname);
    if (unlinkBlocked) return new Response(null, { status: 503 });
    if (url.includes("kakao.com")) assert.equal(request.body.get("target_id"), "123");
    else assert.equal(request.body.get("token"), "naver-refresh");
    return new Response(null);
  });
  const accounts = createAccounts(db, "test-only-identity-secret", { userLimit: 2, globalLimit: 3, unlink });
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
          iss: originGoogle, aud: "test-google", sub: code, iat, exp: iat + 3600,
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
    return { finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(payload) }] }) };
  };
  app = createApp({ social: { auth, accounts }, client: { beta: { messages: { stream } } } });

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
  return { browser, accounts, db, calls: () => calls, unlinks, failUnlink: () => { unlinkBlocked = true; } };
}

test("OAuth callbacks, current approval, account isolation and session revocation", async (t) => {
  const { browser, db, unlinks, failUnlink } = await fixture(t);
  const admin = browser();
  const kakao = browser();
  const naver = browser();
  const unverified = browser();
  assert.equal((await browser().signin("naver", "bad-state", true)).authenticated, false);
  assert.equal((await unverified.signin("google", "unverified")).admin, false);
  const owner = await admin.signin("google", "verified");
  const first = await kakao.signin("kakao", "kakao");
  const second = await naver.signin("naver", "naver");
  assert.equal(owner.status, "pending");
  assert.equal(owner.admin, true);
  for (const member of [first, second]) {
    assert.equal(member.status, "pending");
    assert.equal(member.admin, false);
  }
  const approve = (id, action = "approve") => admin.request("/api/admin/members/" + id, {
    method: "POST", accountId: owner.accountId, body: { action },
  });
  assert.equal((await kakao.request("/api/admin", { accountId: first.accountId })).status, 403);
  assert.equal((await kakao.request("/api/state", { accountId: first.accountId })).status, 403);
  assert.equal((await approve(first.accountId)).status, 200);
  assert.equal((await approve(second.accountId, "reject")).status, 200);
  assert.equal((await naver.request("/api/state", { accountId: second.accountId })).status, 403);
  assert.equal((await approve(second.accountId)).status, 200);
  const draft = { ingredients: [{ name: "두부" }], conditions: { allergies: "땅콩" }, images: ["ignored"], plan: { injected: true } };
  const save = { method: "POST", body: draft, accountId: first.accountId };
  assert.equal((await kakao.request("/api/state", { ...save, requestOrigin: "http://other.test" })).status, 403);
  assert.equal((await kakao.request("/api/state", save)).status, 200);
  const saved = await (await kakao.request("/api/state", { accountId: first.accountId })).json();
  assert.equal(saved.conditions.allergies, "땅콩");
  assert.equal(saved.plan, null);
  assert.equal(Object.hasOwn(saved, "images"), false);
  assert.equal((await naver.request("/api/state", { accountId: first.accountId })).status, 409);
  assert.deepEqual(await (await naver.request("/api/state", { accountId: second.accountId })).json(), { plan: null });
  assert.equal((await approve(first.accountId, "block")).status, 200);
  assert.equal((await kakao.request("/api/state", { accountId: first.accountId })).status, 403);
  assert.equal((await approve(first.accountId)).status, 200);
  const otherSession = browser();
  assert.equal((await otherSession.signin("kakao", "kakao-other")).accountId, first.accountId);
  const oldCookie = [...kakao.cookies];
  assert.equal((await kakao.request("/api/logout", { method: "POST", body: {}, accountId: first.accountId })).status, 200);
  for (const pair of oldCookie) kakao.cookies.set(...pair);
  assert.equal((await kakao.request("/api/state", { accountId: first.accountId })).status, 401);
  assert.equal((await otherSession.request("/api/account/delete", { method: "POST", body: {}, accountId: first.accountId })).status, 200);
  const renewed = await kakao.signin("kakao", "kakao-renewed");
  assert.equal(renewed.status, "pending");
  assert.notEqual(renewed.accountId, first.accountId);
  assert.equal((await approve(renewed.accountId)).status, 200);
  assert.deepEqual(await (await kakao.request("/api/state", { accountId: renewed.accountId })).json(), { plan: null });
  assert.equal((await approve(renewed.accountId, "delete")).status, 200);
  assert.equal((await kakao.request("/api/state", { accountId: renewed.accountId })).status, 401);
  const { rows: [stored] } = await db.query("select revocation from fridge_private.members where id = $1", [second.accountId]);
  assert.ok(!stored.revocation.includes("naver-refresh"));
  assert.deepEqual(unlinks, ["/v1/user/unlink", "/v1/user/unlink"]);
  failUnlink();
  assert.equal((await approve(second.accountId, "delete")).status, 502);
  assert.equal((await naver.request("/api/state", { accountId: second.accountId })).status, 200);
  assert.equal(unlinks.at(-1), "/oauth2.0/revoke");
});

test("quota uses real Postgres SQL for attempts, retry, totals, concurrent calls and re-signup", async (t) => {
  const { browser, accounts, calls } = await fixture(t);
  const kakao = browser();
  const user = await kakao.signin("kakao", "kakao");
  await accounts.changeStatus(user.accountId, "approve");
  const plan = {
    startDate: localDay(new Date()), ingredients: [{ name: "두부" }],
    conditions: { days: 1, mealsPerDay: 1, allergies: "땅콩" },
  };
  const result = await kakao.request("/api/plan", { method: "POST", body: plan, accountId: user.accountId });
  assert.equal(result.status, 200);
  assert.equal(calls(), 2);
  const state = await (await kakao.request("/api/state", { accountId: user.accountId })).json();
  assert.equal(state.plan.days[0].meals[0].name, "두부조림");
  assert.equal((await kakao.request("/api/plan", { method: "POST", body: plan, accountId: user.accountId })).status, 429);
  await accounts.remove(user.accountId);
  const renewed = await kakao.signin("kakao", "kakao-again");
  await accounts.changeStatus(renewed.accountId, "approve");
  await assert.rejects(accounts.reserve(renewed.accountId), /개인|내 AI/);
  const naver = browser();
  const other = await naver.signin("naver", "naver");
  await accounts.changeStatus(other.accountId, "approve");
  const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => accounts.reserve(other.accountId)));
  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.deepEqual((await accounts.adminList()).totals, { today: 3, lifetime: 3 });
  assert.equal(calls(), 2);
});

test("incomplete config and online deployments cannot use offline bypass", async (t) => {
  assert.equal(configureSocial({ APP_ORIGIN: "http://localhost:3000" }, { secure: true }), null);
  for (const options of [{ vercel: true }, { production: true }, { allowLan: true }, { offlineMock: false }]) {
    const app = createApp({ mock: true, offlineMock: true, ...options });
    const server = app.listen(0, "127.0.0.1");
    t.after(() => { server.closeAllConnections(); server.close(); });
    await new Promise((resolve) => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await (await fetch(origin + "/api/status")).json()).locked, true);
    const res = await fetch(origin + "/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 503);
  }
});

test("Vercel security headers match Express and OAuth cookies stay bound to the configured HTTPS host", async (t) => {
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  const headers = config.headers.find(({ source }) => source === "/(.*)").headers;
  assert.deepEqual(Object.fromEntries(headers.map(({ key, value }) => [key, value])), SECURITY_HEADERS);

  const origin = "https://fridge.example.test";
  const auth = createSocialAuth({ origin, secret, credentials, accounts: {}, adminEmail });
  const server = createApp({ social: { auth, accounts: {} }, vercel: true }).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve) => server.once("listening", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/auth/csrf`;
  const request = (host) => new Promise((resolve, reject) => {
    http.get(endpoint, { headers: { host, "x-forwarded-host": "alias.example.test" } }, (response) => {
      response.resume();
      resolve(response);
    }).on("error", reject);
  });
  const alias = await request("alias.example.test");
  assert.equal(alias.headers.location, origin);
  assert.equal(alias.headers["set-cookie"], undefined);
  const canonical = await request("fridge.example.test");
  assert.equal(canonical.statusCode, 200);
  const cookies = canonical.headers["set-cookie"];
  assert.ok(cookies.some((cookie) => /^__Host-authjs\.csrf-token=/.test(cookie)));
  assert.ok(cookies.every((cookie) => /; Secure/i.test(cookie) && /; HttpOnly/i.test(cookie) && !/; Domain=/i.test(cookie)));
});
