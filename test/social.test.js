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
const photos = {
  images: [{ mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR64AAAAASUVORK5CYII=" }],
};
const baseMigration = new URL("../supabase/migrations/20261204000000_fridge_social.sql", import.meta.url);
const aiMigration = new URL("../supabase/migrations/20261205050000_fridge_ai_controls.sql", import.meta.url);

async function fixture(t, { mock = false, globalLimit = 3 } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(baseMigration, "utf8"));
  await db.exec(await readFile(aiMigration, "utf8"));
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
  app = createApp({ social: { auth, accounts }, mock, client: { beta: { messages: { stream } } } });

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

test("OAuth callbacks, current approval, account isolation and session revocation", async (t) => {
  const { browser, db, unlinks, failUnlink, calls } = await fixture(t);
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
  const recognize = (member, id) => member.request("/api/recognize", { method: "POST", body: photos, accountId: id });
  assert.equal((await recognize(kakao, first.accountId)).status, 403);
  assert.equal((await approve(first.accountId)).status, 200);
  assert.equal((await approve(second.accountId, "reject")).status, 200);
  assert.equal((await naver.request("/api/state", { accountId: second.accountId })).status, 403);
  assert.equal((await recognize(naver, second.accountId)).status, 403);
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
  assert.equal((await recognize(kakao, first.accountId)).status, 403);
  assert.equal(calls(), 0);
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
  const renewedResponse = await kakao.request("/api/recognize", {
    method: "POST", body: photos, accountId: renewed.accountId,
  });
  assert.equal(renewedResponse.status, 429);
  assert.match((await renewedResponse.json()).error, /내 AI/);
  const naver = browser();
  const other = await naver.signin("naver", "naver");
  await accounts.changeStatus(other.accountId, "approve");
  const request = () => naver.request("/api/recognize", { method: "POST", body: photos, accountId: other.accountId });
  const outcomes = await Promise.all(Array.from({ length: 6 }, request));
  assert.equal(outcomes.filter(({ status }) => status === 200).length, 1);
  assert.equal(outcomes.filter(({ status }) => status === 429).length, 5);
  for (const response of outcomes) {
    const body = await response.json();
    if (response.ok) assert.deepEqual(body, { ingredients: [] });
    else assert.match(body.error, /전체 AI/);
  }
  assert.deepEqual((await accounts.adminList()).totals, { today: 3, lifetime: 3, adminToday: 0, adminLifetime: 0 });
  assert.equal(calls(), 3);
});

test("AI settings and independently metered administrator access require the verified session", async (t) => {
  const { browser, accounts, calls } = await fixture(t);
  const admin = browser();
  const sameGoogleIdentity = browser();
  const kakao = browser();
  const owner = await admin.signin("google", "verified");
  const unverified = await sameGoogleIdentity.signin("google", "same-unverified");
  const user = await kakao.signin("kakao", "kakao");
  assert.equal(unverified.accountId, owner.accountId);
  assert.equal(unverified.admin, false);
  const settings = (id, body, actor = admin, accountId = owner.accountId) => actor.request(`/api/admin/members/${id}/ai`, {
    method: "POST", body, accountId,
  });
  const recognize = (actor, accountId) => actor.request("/api/recognize", {
    method: "POST", body: { ...photos, admin: true, dailyLimit: 0 }, accountId,
  });
  const list = async () => (await admin.request("/api/admin", { accountId: owner.accountId })).json();
  assert.equal((await recognize(admin, owner.accountId)).status, 403);
  await accounts.changeStatus(owner.accountId, "approve");
  await accounts.changeStatus(user.accountId, "approve");
  assert.equal((await settings(user.accountId, { enabled: false, dailyLimit: null }, sameGoogleIdentity)).status, 403);
  assert.equal((await settings(user.accountId, { enabled: false, dailyLimit: null }, kakao, user.accountId)).status, 403);
  for (const dailyLimit of [undefined, false, "1", 0, -1, 1.5, 1_000_001]) {
    assert.equal((await settings(user.accountId, { enabled: true, dailyLimit })).status, 400);
  }
  assert.equal((await settings(user.accountId, { enabled: "false", dailyLimit: 1 })).status, 400);
  assert.equal((await settings(owner.accountId, { enabled: true, dailyLimit: 1 })).status, 200);
  assert.equal((await settings(user.accountId, { enabled: true, dailyLimit: 1 })).status, 200);
  assert.equal((await recognize(admin, owner.accountId)).status, 200);
  assert.equal((await recognize(kakao, user.accountId)).status, 200);
  assert.equal((await recognize(kakao, user.accountId)).status, 429);
  assert.equal((await recognize(sameGoogleIdentity, owner.accountId)).status, 200);
  assert.equal((await recognize(sameGoogleIdentity, owner.accountId)).status, 429);
  assert.equal((await settings(user.accountId, { enabled: false, dailyLimit: null })).status, 200);
  const suspended = await recognize(kakao, user.accountId);
  assert.equal(suspended.status, 403);
  assert.match((await suspended.json()).error, /중지/);
  assert.equal((await kakao.request("/api/state", { accountId: user.accountId })).status, 200);
  const { members } = await list();
  const rowFor = (id) => members.find((member) => member.id === id);
  assert.deepEqual([rowFor(user.accountId).status, rowFor(user.accountId).ai_enabled, rowFor(user.accountId).effective_daily_limit],
    ["approved", false, 2]);
  assert.equal(rowFor(owner.accountId).effective_daily_limit, null);
  await accounts.changeStatus(user.accountId, "block");
  await accounts.changeStatus(user.accountId, "approve");
  assert.equal((await recognize(kakao, user.accountId)).status, 403);
  assert.equal((await settings(user.accountId, { enabled: true, dailyLimit: null })).status, 200);
  assert.equal((await recognize(kakao, user.accountId)).status, 200);
  assert.equal((await recognize(kakao, user.accountId)).status, 429);
  const adminPlan = await admin.request("/api/plan", {
    method: "POST", accountId: owner.accountId,
    body: {
      startDate: localDay(new Date()), ingredients: [{ name: "두부" }],
      conditions: { days: 1, mealsPerDay: 1, allergies: "땅콩" },
    },
  });
  assert.equal(adminPlan.status, 200);
  assert.equal((await adminPlan.json()).days[0].meals[0].name, "두부조림");
  assert.equal((await recognize(admin, owner.accountId)).status, 200);
  assert.equal((await recognize(admin, owner.accountId)).status, 200);
  const exhausted = await list();
  assert.deepEqual(exhausted.totals, { today: 3, lifetime: 3, adminToday: 5, adminLifetime: 5 });
  const adminRow = exhausted.members.find(({ id }) => id === owner.accountId);
  assert.deepEqual([adminRow.attempts, adminRow.admin_attempts], [1, 5]);
  assert.equal(calls(), 8);
});

test("allergy retries apply changed AI settings, approval and session validity", async (t) => {
  const { browser, accounts, calls, onAttempt } = await fixture(t, { globalLimit: 10 });
  const plan = {
    startDate: localDay(new Date()), ingredients: [{ name: "두부" }],
    conditions: { days: 1, mealsPerDay: 1, allergies: "땅콩" },
  };
  const changes = [
    [403, /중지/, (id) => accounts.changeAiSettings(id, { enabled: false, dailyLimit: null })],
    [429, /내 AI/, (id) => accounts.changeAiSettings(id, { enabled: true, dailyLimit: 1 })],
    [403, /승인/, (id) => accounts.changeStatus(id, "block")],
    [403, /승인/, (id, user) => user.request("/api/logout", { method: "POST", body: {}, accountId: id })],
  ];
  for (const [index, [status, message, change]] of changes.entries()) {
    const user = browser();
    const { accountId } = await user.signin("google", `retry-${index}`);
    await accounts.changeStatus(accountId, "approve");
    onAttempt(() => change(accountId, user));
    const response = await user.request("/api/plan", { method: "POST", body: plan, accountId });
    assert.equal(response.status, status);
    assert.match((await response.json()).error, message);
    assert.equal(calls(), index + 1);
  }
});

test("mock mode checks AI access without counting or capping attempts", async (t) => {
  const { browser, accounts, calls } = await fixture(t, { mock: true });
  const user = browser();
  const { accountId } = await user.signin("kakao", "kakao");
  const recognize = () => user.request("/api/recognize", { method: "POST", body: photos, accountId });
  await accounts.changeStatus(accountId, "approve");
  await accounts.changeAiSettings(accountId, { enabled: false, dailyLimit: 1 });
  assert.equal((await recognize()).status, 403);
  await accounts.changeAiSettings(accountId, { enabled: true, dailyLimit: 1 });
  assert.equal((await recognize()).status, 200);
  assert.equal((await recognize()).status, 200);
  assert.equal(calls(), 2);
  assert.deepEqual((await accounts.adminList()).totals, { today: 0, lifetime: 0, adminToday: 0, adminLifetime: 0 });
});

test("additive migration preserves existing usage and grants the invoker function only to the app role", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(baseMigration, "utf8"));
  await db.exec(`
    create role fridge_app login;
    create role other_role;
    grant usage on schema fridge_private to fridge_app, other_role;
    grant select, insert, update, delete on fridge_private.members, fridge_private.sessions to fridge_app;
    grant select, insert, update on fridge_private.global_usage to fridge_app;
    grant select, insert, update, delete on fridge_private.member_usage to fridge_app;
  `);
  const accounts = createAccounts(db, "test-only-identity-secret", { userLimit: 3, globalLimit: 4 });
  const sessionId = await accounts.register({ provider: "google", subject: "original", name: "Original" });
  const { id } = await accounts.member(sessionId);
  await accounts.changeStatus(id, "approve");
  await db.query("select fridge_private.reserve_attempt($1, 3, 4)", [id]);
  await db.exec(await readFile(aiMigration, "utf8"));
  await db.exec("set role other_role");
  await assert.rejects(db.query("select fridge_private.reserve_ai_attempt($1, $2, 3, 4, true, false)", [id, sessionId]),
    /permission denied for function/);
  await db.exec("set role fridge_app");
  const data = await accounts.adminList(null);
  const [member] = data.members;
  assert.deepEqual([member.ai_enabled, member.ai_daily_limit, member.effective_daily_limit, member.attempts], [true, null, 3, 1]);
  assert.deepEqual(data.totals, { today: 1, lifetime: 1, adminToday: 0, adminLifetime: 0 });
  await accounts.changeAiSettings(id, { enabled: true, dailyLimit: 1 });
  await assert.rejects(accounts.reserve({ id, sessionId, admin: false }), /내 AI/);
  await accounts.reserve({ id, sessionId, admin: true });
  assert.deepEqual((await accounts.adminList(null)).totals, { today: 1, lifetime: 1, adminToday: 1, adminLifetime: 1 });
  // 남은 횟수 조회도 추가 권한 없이 앱 역할로 실행돼요.
  assert.equal((await accounts.usage({ id, admin: false, provider: "google" })).remaining, 0);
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

test("status reports the signed-in name and today's remaining AI uses", async (t) => {
  const { browser, accounts } = await fixture(t, { globalLimit: 10 });
  const admin = browser();
  const user = browser();
  const owner = await admin.signin("google", "verified");
  const member = await user.signin("kakao", "kakao");
  assert.deepEqual([member.name, member.provider, member.ai], ["카카오 사용자", "kakao", undefined]);
  await accounts.changeStatus(owner.accountId, "approve");
  await accounts.changeStatus(member.accountId, "approve");
  const status = async (actor) => (await actor.request("/api/status")).json();
  assert.deepEqual((await status(user)).ai, { enabled: true, unlimited: false, limit: 2, remaining: 2, shared: false });
  await user.request("/api/recognize", { method: "POST", body: photos, accountId: member.accountId });
  assert.equal((await status(user)).ai.remaining, 1);
  assert.deepEqual((await status(admin)).ai, { enabled: true, unlimited: true, limit: null, remaining: null, shared: false });
  await accounts.changeAiSettings(member.accountId, { enabled: true, dailyLimit: 20 });
  assert.deepEqual((await status(user)).ai, { enabled: true, unlimited: false, limit: 20, remaining: 9, shared: true });
  await accounts.changeAiSettings(member.accountId, { enabled: true, dailyLimit: 1 });
  assert.equal((await status(user)).ai.remaining, 0);
  await accounts.changeAiSettings(member.accountId, { enabled: false, dailyLimit: null });
  assert.deepEqual([(await status(user)).ai.enabled, (await status(user)).ai.remaining], [false, 0]);
});

test("shopping checks are saved with the account", async (t) => {
  const { browser, accounts } = await fixture(t);
  const user = browser();
  const { accountId } = await user.signin("kakao", "kakao");
  await accounts.changeStatus(accountId, "approve");
  const body = { ingredients: [], conditions: {}, checked: ["대파"] };
  assert.equal((await user.request("/api/state", { method: "POST", body, accountId })).status, 200);
  assert.deepEqual((await (await user.request("/api/state", { accountId })).json()).checked, ["대파"]);
});

test("today's suggestion leaves the plan alone until the member places it", async (t) => {
  const { browser, accounts, calls } = await fixture(t, { globalLimit: 10 });
  const user = browser();
  const { accountId } = await user.signin("kakao", "kakao");
  await accounts.changeStatus(accountId, "approve");
  await accounts.changeAiSettings(accountId, { enabled: true, dailyLimit: 5 });
  const post = (path, body) => user.request(path, { method: "POST", body, accountId });
  const stored = async () => (await user.request("/api/state", { accountId })).json();
  const today = localDay(new Date());
  const draft = { ingredients: [{ name: "두부" }], conditions: {}, checked: ["대파"], reviewed: true };
  const generate = (days, extra) => post("/api/plan", {
    startDate: today, ingredients: [{ name: "두부" }], conditions: { days, mealsPerDay: 1 }, ...extra,
  });
  await post("/api/state", draft);

  // 식단이 없을 때의 추천
  const first = await (await generate(1, { suggestion: true })).json();
  assert.equal(first.suggestion.date, today);
  assert.deepEqual((await stored()).plan, { days: [], suggestion: first.suggestion });

  assert.equal((await generate(2)).status, 200);
  const weekly = (await stored()).plan;
  assert.equal(weekly.suggestion, undefined);
  assert.equal((await generate(2, { suggestion: true })).status, 400);
  const { suggestion } = await (await generate(1, { suggestion: true })).json();
  const waiting = await stored();
  assert.deepEqual(waiting.plan, { ...weekly, suggestion });
  assert.deepEqual(waiting.checked, ["대파"]);
  assert.equal(calls(), 3);

  const target = { id: suggestion.id, today, date: weekly.days[1].date, slot: "저녁", allergies: "" };
  assert.equal((await post("/api/plan/place", { ...target, id: "other" })).status, 409);
  assert.equal((await post("/api/plan/place", { ...target, slot: "아침" })).status, 409);
  assert.equal((await post("/api/plan/place", { ...target, today: "2000-01-01" })).status, 400);
  const refused = await post("/api/plan/place", { ...target, allergies: "땅콩" });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /알레르기/);
  // 요청에 빠져 있어도 계정에 저장된 알레르기를 확인해요.
  await post("/api/state", { ...draft, conditions: { allergies: "땅콩" } });
  assert.equal((await post("/api/plan/place", target)).status, 409);
  await post("/api/state", draft);
  assert.deepEqual((await stored()).plan, { ...weekly, suggestion });

  const placed = await post("/api/plan/place", target);
  assert.equal(placed.status, 200);
  const { plan } = await placed.json();
  assert.deepEqual(plan.days[0], weekly.days[0]);
  assert.equal(plan.days[1].meals[0].name, suggestion.meal.name);
  assert.deepEqual((await stored()).plan, plan);
  assert.equal((await post("/api/plan/place", target)).status, 409);
  assert.equal(calls(), 3);
  assert.equal((await accounts.adminList()).totals.today, 3);
});

test("swapping one meal charges once, keeps the old menu on failure and stays out of past plans", async (t) => {
  const { browser, accounts, calls, onAttempt } = await fixture(t, { globalLimit: 30 });
  const user = browser();
  const { accountId } = await user.signin("kakao", "kakao");
  await accounts.changeStatus(accountId, "approve");
  await accounts.changeAiSettings(accountId, { enabled: true, dailyLimit: 20 });
  const post = (path, body) => user.request(path, { method: "POST", body, accountId });
  const stored = async () => (await user.request("/api/state", { accountId })).json();
  const used = async () => (await accounts.adminList()).totals.today;
  const today = localDay(new Date());
  const ingredients = [{ name: "두부" }];
  const draft = { ingredients, conditions: {}, checked: ["대파"], reviewed: true };
  await post("/api/state", draft);
  const generate = () => post("/api/plan", { startDate: today, ingredients, conditions: { days: 2, mealsPerDay: 1 } });

  // 새 식단을 만들 때마다 이전 식단이 남아요.
  assert.equal((await generate()).status, 200);
  assert.equal((await stored()).plan.history, undefined);
  assert.equal((await generate()).status, 200);
  const { suggestion } = await (await post("/api/plan", {
    startDate: today, ingredients, conditions: { days: 1, mealsPerDay: 1 }, suggestion: true,
  })).json();
  const before = (await stored()).plan;
  assert.deepEqual([before.history.length, before.history[0].history], [1, undefined]);

  // 저장된 식단의 이름을 바꿔 두면 모의 응답("두부조림"/"땅콩 두부조림")과 다른 메뉴가 돼요.
  await accounts.changePlan(accountId, ({ plan }) => {
    plan.days[0].meals[0].name = "처음 메뉴";
    return plan;
  });
  const kept = (await stored()).plan;
  const body = {
    startDate: today, date: today, slot: "저녁", current: "처음 메뉴", ingredients,
    conditions: { days: 1, mealsPerDay: 1 },
  };
  const swap = (extra) => post("/api/plan/swap", { ...body, ...extra });
  let count = await used();
  // 화면이 오래됐으면 AI 를 부르지 않아요.
  assert.equal((await swap({ current: "다른 이름" })).status, 409);
  assert.equal((await swap({ slot: "아침" })).status, 409);
  assert.equal(await used(), count);

  // 계정에 저장된 알레르기는 요청에 없어도 적용해요.
  await post("/api/state", { ...draft, conditions: { allergies: "땅콩" } });
  const swapped = await swap();
  assert.equal(swapped.status, 200);
  const { plan } = await swapped.json();
  assert.equal(await used(), count + 1);
  assert.deepEqual([plan.days[0].meals[0].name, plan.days[0].meals[0].allergies], ["두부조림", "땅콩"]);
  assert.deepEqual(plan.days[1], before.days[1]);
  assert.deepEqual([plan.history, plan.suggestion], [before.history, undefined]);
  assert.deepEqual((await stored()).plan, { ...plan, suggestion });
  assert.deepEqual((await stored()).checked, draft.checked);

  // 기다리는 동안 알레르기가 늘면 넣지 않아요.
  await accounts.changePlan(accountId, () => kept);
  await post("/api/state", draft);
  count = await used();
  const changed = calls();
  onAttempt(() => post("/api/state", { ...draft, conditions: { allergies: "두부" } }));
  const late = await swap();
  assert.equal(late.status, 409);
  assert.match((await late.json()).error, /알레르기/);
  assert.equal(calls(), changed + 1);
  assert.deepEqual((await stored()).plan, kept);

  // 기다리는 동안 자리가 바뀌면 덮어쓰지 않아요.
  await post("/api/state", draft);
  onAttempt(() => accounts.changePlan(accountId, ({ plan: current }) => {
    current.days[0].meals[0].name = "그새 바뀐 메뉴";
    return current;
  }));
  assert.equal((await swap()).status, 409);
  assert.equal((await stored()).plan.days[0].meals[0].name, "그새 바뀐 메뉴");

  // 한도를 넘으면 기존 메뉴 그대로예요.
  onAttempt(() => {});
  await accounts.changePlan(accountId, () => kept);
  await accounts.changeAiSettings(accountId, { enabled: true, dailyLimit: 1 });
  assert.equal((await swap()).status, 429);
  assert.deepEqual((await stored()).plan, kept);
});
