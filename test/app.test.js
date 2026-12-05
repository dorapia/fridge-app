import assert from "node:assert/strict";
import http from "node:http";
import { after, describe, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { formatDay, localDay, mergeIngredients, parseState } from "../public/lib.js";
import { findViolations, matchAllergies, parseAllergies } from "../public/allergy.js";
import { createApp } from "../src/app.js";
import { createPlan, readJson } from "../src/claude.js";
import { createMockClient } from "../src/mock.js";
import { LIMITS } from "../src/validate.js";

const NOW = new Date(2026, 11, 30, 12);
const TODAY = "2026-12-30";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64");

const servers = [];
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

async function listen(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

const start = (options = {}) => listen(createApp({ client: createMockClient({ delayMs: 0 }), mock: true, offlineMock: true, now: () => NOW, ...options }));

async function post(base, path, body, headers = { "Content-Type": "application/json" }) {
  const response = await fetch(base + path, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

const planBody = (overrides = {}, conditions = {}) => ({
  startDate: TODAY,
  ingredients: [{ name: "두부", quantity: "1모", expiry: "2026-12-31" }, { name: "대파", expiry: "" }],
  conditions: { allergies: "", dislikes: "", notes: "", maxMinutes: null, days: 3, mealsPerDay: 2, ...conditions },
  ...overrides,
});

const meal = (extra = {}) => ({
  name: "두부조림",
  usedIngredients: ["두부"],
  missingIngredients: [],
  steps: ["두부를 썰어 졸여요."],
  cookMinutes: 20,
  ...extra,
});
const message = (value, extra = {}) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(value) }], ...extra });

/** 정해 둔 응답을 차례로 돌려주는 가짜 클라이언트 */
function scripted(...replies) {
  const calls = [];
  const stream = (params) => {
    calls.push(params);
    return { finalMessage: async () => replies[Math.min(calls.length, replies.length) - 1] };
  };
  return { calls, beta: { messages: { stream } } };
}

describe("endpoints (mock)", () => {
  test("status and static files", async () => {
    const base = await start({ mock: true });
    assert.deepEqual(await (await fetch(`${base}/api/status`)).json(), {
      authRequired: false,
      authenticated: true,
      mock: true,
      ready: true,
      maxPhotos: 5,
    });
    const page = await fetch(base);
    assert.match(await page.text(), /집밥노트/);
    assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
    for (const path of ["/app.js", "/lib.js", "/style.css"]) assert.equal((await fetch(base + path)).status, 200);
    for (const path of ["/.env", "/server.js", "/..%2fserver.js"]) assert.notEqual((await fetch(base + path)).status, 200);
  });

  test("recognize", async () => {
    const base = await start();
    const ok = await post(base, "/api/recognize", { images: [{ data: JPEG, mediaType: "image/jpeg" }] });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.ingredients.length > 0);
  });

  test("shopping lookup returns the lowest-priced in-stock candidate and preserves unknown stock", async (t) => {
    const originalKey = process.env.APICK_API_KEY;
    t.after(() => {
      if (originalKey === undefined) delete process.env.APICK_API_KEY;
      else process.env.APICK_API_KEY = originalKey;
    });
    const base = await start();
    const headers = { "Content-Type": "application/json", Origin: base };
    const lookup = (preference) => post(base, "/api/shopping/product", { name: "두부", preference }, headers);
    delete process.env.APICK_API_KEY;
    assert.deepEqual((await lookup("price")).body, { configured: false, product: null });

    process.env.APICK_API_KEY = "test-key";
    const originalFetch = globalThis.fetch;
    let upstreamFailure = false;
    t.mock.method(globalThis, "fetch", (url, options) => {
      if (url !== "https://apick.app/rest/coupang_product") return originalFetch(url, options);
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, "Bearer test-key");
      if (upstreamFailure) return Response.json({ result: { error: "Insufficient credits" } });
      const candidate = (id, price, inStock) => ({
        title: `두부 ${id}`, url: `https://www.coupang.com/vp/products/${id}`, price_won: price, is_in_stock: inStock,
      });
      const keyword = options.body.get("keyword");
      assert.ok(["두부", "두부 유기농"].includes(keyword));
      return Response.json({ data: { candidates: keyword === "두부"
        ? [candidate(1, 1000, false), candidate(2, 4000, true), candidate(3, 2500, true)]
        : [candidate(4, null, null)] } });
    });
    assert.deepEqual((await lookup("price")).body.product, {
      name: "두부 3", url: "https://www.coupang.com/vp/products/3", price: 2500, inStock: true,
    });
    assert.deepEqual((await lookup("organic")).body.product, {
      name: "두부 4", url: "https://www.coupang.com/vp/products/4", price: null, inStock: null,
    });
    assert.equal((await lookup("invalid")).status, 400);
    upstreamFailure = true;
    assert.equal((await lookup("price")).status, 502);
  });

  test("recognize rejects bad input", async () => {
    const base = await start();
    const image = { data: JPEG, mediaType: "image/jpeg" };
    const cases = [
      [{ images: [] }, 400],
      [{ images: Array(6).fill(image) }, 400],
      [{ images: [{ ...image, mediaType: "image/heic" }] }, 400],
      [{ images: [{ ...image, mediaType: "toString" }] }, 400],
      [{ images: [{ ...image, data: "!!!!" }] }, 400],
      [{ images: [{ ...image, data: Buffer.from("hello world!").toString("base64") }] }, 400],
      [{ images: [{ ...image, data: "A".repeat(LIMITS.maxImageBase64 + 4) }] }, 413],
      [{ images: [{ ...image, data: "A".repeat(LIMITS.recognizeBody) }] }, 413],
      ["{not json", 400],
    ];
    for (const [body, status] of cases) {
      const result = await post(base, "/api/recognize", body);
      assert.equal(result.status, status, JSON.stringify(result.body));
      assert.match(result.body.error, /[가-힣]/);
    }
    assert.equal((await post(base, "/api/recognize", "images=1", { "Content-Type": "text/plain" })).status, 415);
  });

  test("plan has real dates across a year boundary", async () => {
    const base = await start();
    const result = await post(base, "/api/plan", planBody());
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.days.map((d) => d.date), ["2026-12-30", "2026-12-31", "2027-01-01"]);
    assert.deepEqual(result.body.days[0].meals.map((m) => m.slot), ["점심", "저녁"]);
  });

  test("plan rejects bad input", async () => {
    const base = await start();
    const bodies = [
      planBody({ startDate: "2026-01-01" }),
      planBody({ startDate: "2026-13-01" }),
      planBody({ ingredients: [] }),
      planBody({ ingredients: [null] }),
      planBody({ ingredients: [{ name: " " }] }),
      planBody({ ingredients: [{ name: "a".repeat(41) }] }),
      planBody({ ingredients: [{ name: "두부", expiry: "2026-02-30" }] }),
      planBody({ ingredients: [{ name: "두부", expiry: "2026-12-01" }] }), // 전부 기한 지남
      planBody({}, { days: 8 }),
      planBody({}, { mealsPerDay: 0 }),
      planBody({}, { maxMinutes: "30" }),
      planBody({}, { notes: "가".repeat(501) }),
      { startDate: TODAY },
    ];
    for (const body of bodies) assert.equal((await post(base, "/api/plan", body)).status, 400, JSON.stringify(body));
  });

  test("missing key gives 503; foreign Host is blocked", async () => {
    const base = await start({ client: null });
    const result = await post(base, "/api/plan", planBody());
    assert.equal(result.status, 503);
    assert.match(result.body.error, /ANTHROPIC_API_KEY/);

    const statusFor = (url, host) =>
      new Promise((resolve) => http.get(url, { headers: { host } }, (res) => (res.resume(), resolve(res.statusCode))));
    assert.equal(await statusFor(base, "evil.example"), 403);
    assert.equal(await statusFor(base, "192.168.0.5:3000"), 403);
    const lan = await start({ allowLan: true });
    assert.equal(await statusFor(lan, "192.168.0.5:3000"), 200);
    assert.equal(await statusFor(lan, "evil.example"), 403);
  });
});

test("client disconnect cancels the upstream call", async () => {
  let started, aborted;
  const startedPromise = new Promise((resolve) => (started = resolve));
  const abortedPromise = new Promise((resolve) => (aborted = resolve));
  const stream = (_params, { signal }) => ({
    finalMessage: () =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => (aborted(true), reject(new Anthropic.APIUserAbortError())));
        started();
      }),
  });
  const base = await start({ client: { beta: { messages: { stream } } } });
  const controller = new AbortController();
  const request = fetch(`${base}/api/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(planBody()),
    signal: controller.signal,
  }).catch(() => {});
  await startedPromise;
  controller.abort();
  assert.equal(await abortedPromise, true);
  await request;
});

describe("plan rules", () => {
  const input = (conditions = {}, ingredients) => ({
    startDate: TODAY,
    ingredients: ingredients ?? [{ name: "두부", quantity: "", expiry: "" }],
    conditions: { allergies: "", dislikes: "", notes: "", maxMinutes: null, days: 1, mealsPerDay: 1, ...conditions },
  });
  const plan = (m) => message({ days: [{ date: TODAY, meals: [m] }], notes: "" });

  test("allergy violation retries once, then succeeds", async () => {
    const client = scripted(plan(meal({ missingIngredients: ["땅콩"] })), plan(meal()));
    const result = await createPlan(client, input({ allergies: "땅콩" }));
    assert.equal(client.calls.length, 2);
    assert.match(client.calls[1].messages[0].content[1].text, /땅콩/);
    assert.equal(result.days[0].meals[0].name, "두부조림");
  });

  test("repeated violation is never returned", async () => {
    const client = scripted(plan(meal({ steps: ["새우를 볶아요."] })));
    await assert.rejects(createPlan(client, input({ allergies: "갑각류" })), /알레르기/);
    assert.equal(client.calls.length, 2);
  });

  test("expired excluded, unknown ingredients moved to missing, warnings added", async () => {
    const client = scripted(plan(meal({ usedIngredients: ["두부 1모", "양파"], cookMinutes: 40 })));
    const result = await createPlan(
      client,
      input({ maxMinutes: 30 }, [{ name: "두부", quantity: "", expiry: "" }, { name: "우유", quantity: "", expiry: "2026-12-29" }]),
    );
    assert.deepEqual(result.excluded.expired, ["우유"]);
    assert.doesNotMatch(client.calls[0].messages[0].content[0].text, /우유/);
    assert.deepEqual(result.days[0].meals[0].usedIngredients, ["두부 1모"]);
    assert.deepEqual(result.days[0].meals[0].missingIngredients, ["양파"]);
    assert.equal(result.days[0].meals[0].warnings.length, 1);
  });

  test("incomplete plan is rejected", async () => {
    await assert.rejects(createPlan(scripted(message({ days: [], notes: "" })), input()), /빠짐없이/);
  });

  test("stop reasons are checked before parsing", () => {
    assert.throws(() => readJson({ stop_reason: "refusal", content: [] }), /답할 수 없/);
    assert.throws(() => readJson({ stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }), /잘렸/);
    assert.throws(() => readJson({ stop_reason: "pause_turn", content: [] }), /완성되지/);
    assert.throws(() => readJson(message("x", { content: [{ type: "text", text: "{oops" }] })), /읽지 못/);
    const split = [{ type: "text", text: '{"a":' }, { type: "fallback" }, { type: "text", text: "1}" }];
    assert.deepEqual(readJson({ stop_reason: "end_turn", content: split }), { a: 1 });
    const restarted = [{ type: "text", text: '{"a' }, { type: "fallback" }, { type: "text", text: '{"a":2}' }];
    assert.deepEqual(readJson({ stop_reason: "end_turn", content: restarted }), { a: 2 });
  });

  test("allergy matching", () => {
    assert.deepEqual(parseAllergies("땅콩 알레르기, 갑각류\n없음"), ["땅콩", "갑각류"]);
    assert.deepEqual(parseAllergies("땅콩 새우"), ["땅콩", "새우"]);
    assert.deepEqual(matchAllergies("체다 치즈", ["우유"]), ["우유"]);
    assert.deepEqual(matchAllergies("게", ["갑각류"]), ["갑각류"]);
    assert.deepEqual(matchAllergies("땅콩버터", ["우유"]), []);
    // "게", "밀"이 들어간 평범한 문장은 걸리지 않아야 해요.
    const days = [{ meals: [meal({ steps: ["맛있게 볶는 게 좋아요.", "밀폐 용기에 담아요."] })] }];
    assert.deepEqual(findViolations(days, ["게", "밀"]), []);
  });
});

// 실제 SDK 를 로컬 가짜 API 서버에 연결해 요청 형식과 오류 처리를 확인해요. (과금 없음)
describe("real SDK against a local fake API", () => {
  async function withFakeApi(handler) {
    const seen = [];
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        seen.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) });
        handler(res);
      });
    });
    const client = new Anthropic({ apiKey: "test-dummy-not-a-key", authToken: null, baseURL: url, maxRetries: 0 });
    return { seen, base: await start({ client }) };
  }

  const sse = (res, text, stopReason) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    send({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
    send({ type: "content_block_stop", index: 0 });
    send({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    send({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } });
    send({ type: "content_block_stop", index: 1 });
    send({ type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
    send({ type: "message_stop" });
    res.end();
  };
  const images = { images: [{ data: JPEG, mediaType: "image/jpeg" }] };

  test("request shape and streamed response", async () => {
    const found = { ingredients: [{ name: "계란", quantity: "2개", confidence: "high" }] };
    const { seen, base } = await withFakeApi((res) => sse(res, JSON.stringify(found), "end_turn"));
    const result = await post(base, "/api/recognize", images);
    assert.deepEqual(result.body, found);
    const [{ url, headers, body }] = seen;
    assert.match(url, /^\/v1\/messages/);
    assert.equal(headers["anthropic-beta"], undefined);
    assert.equal(body.model, "claude-sonnet-5-5");
    assert.equal(body.fallbacks, undefined);
    assert.equal(body.stream, true);
    assert.equal(body.output_config.effort, "low");
    assert.equal(body.output_config.format.type, "json_schema");
    assert.equal(body.messages[0].content[0].source.media_type, "image/jpeg");
    for (const key of ["thinking", "temperature", "top_p", "tool_choice", "betas"]) assert.ok(!(key in body), key);
  });

  test("truncated and refused responses", async () => {
    for (const [stopReason, status] of [["max_tokens", 502], ["refusal", 422]]) {
      const { base } = await withFakeApi((res) => sse(res, '{"ingr', stopReason));
      const result = await post(base, "/api/recognize", images);
      assert.equal(result.status, status);
      assert.match(result.body.error, /[가-힣]/);
    }
  });

  test("API errors become Korean messages", async (t) => {
    t.mock.method(console, "error", () => {});
    const cases = [
      [400, "invalid_request_error", 502, /처리하지 못/],
      [401, "authentication_error", 502, /API 키/],
      [429, "rate_limit_error", 429, /너무 많/],
      [500, "api_error", 503, /붐벼/],
      [529, "overloaded_error", 503, /붐벼/],
    ];
    for (const [upstream, type, status, pattern] of cases) {
      const { base } = await withFakeApi((res) => {
        res.writeHead(upstream, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type, message: "x" } }));
      });
      const result = await post(base, "/api/recognize", images);
      assert.equal(result.status, status, String(upstream));
      assert.match(result.body.error, pattern);
    }
  });
});

describe("browser helpers", () => {
  test("dates use local time", () => {
    assert.equal(localDay(new Date(2026, 0, 1, 0, 30)), "2026-01-01");
    assert.equal(formatDay("2026-12-04", "2026-12-04"), "12월 4일 (금) · 오늘");
  });

  test("merge keeps user edits and skips duplicates", () => {
    const merged = mergeIngredients([{ id: "1", name: "계란", quantity: "3개" }], [{ name: "계 란" }, { name: "우유" }]);
    assert.deepEqual(merged.map((i) => i.name), ["계란", "우유"]);
    assert.equal(merged[0].quantity, "3개");
  });

  test("broken storage falls back to defaults", () => {
    for (const raw of [null, "{bad", "null", '{"plan":{"days":[{}]},"ingredients":[null]}']) {
      const state = parseState(raw);
      assert.deepEqual([state.ingredients, state.plan, state.conditions.days], [[], null, 3]);
    }
  });
});
