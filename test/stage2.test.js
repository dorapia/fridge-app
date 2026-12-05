import assert from "node:assert/strict";
import http from "node:http";
import { after, describe, test } from "node:test";
import { dayKcal, mealAt, parseState, pastPlans, placeSuggestion, replaceMeal, replacePlan, shoppingList } from "../public/lib.js";
import { createApp } from "../src/app.js";
import { createMockClient } from "../src/mock.js";

const NOW = new Date(2026, 11, 4, 12);
const TODAY = "2026-12-04";
const TOMORROW = "2026-12-05";
const item = (name, expiry = "") => ({ name, quantity: "", expiry });
const dish = (slot, name, extra = {}) => ({
  slot, name, kcal: 400, cookMinutes: 10, usedIngredients: ["두부"], missingIngredients: [], steps: ["끓여요."], warnings: [], ...extra,
});
const week = (label = "처음", date = TODAY) => ({
  days: [
    { date, meals: [dish("점심", `${label} 점심`), dish("저녁", `${label} 저녁`, { missingIngredients: ["된장"] })] },
    { date: TOMORROW, meals: [dish("저녁", `${label} 내일`)] },
  ],
  notes: "참고", excluded: { expired: [], allergens: [] }, conditions: { allergies: "땅콩, 새우" },
});
const names = (plan) => plan.days.flatMap((day) => day.meals.map((meal) => meal.name));

describe("replacing one meal", () => {
  const meal = dish("저녁", "계란찜", { kcal: 250, usedIngredients: ["계란"], missingIngredients: ["대파"], warnings: ["새 경고"] });
  const request = { date: TODAY, slot: "저녁", today: TODAY, meal, allergies: "땅콩" };

  test("changes only that slot and keeps totals, shopping, suggestion and history", () => {
    const plan = { ...week(), suggestion: { id: "s1" }, history: [week("옛")] };
    const before = structuredClone(plan);
    const result = replaceMeal(plan, request);
    assert.deepEqual(plan, before);
    assert.deepEqual(names(result), ["처음 점심", "계란찜", "처음 내일"]);
    assert.deepEqual([mealAt(result, TODAY, "저녁").allergies, mealAt(result, TODAY, "저녁").warnings], ["땅콩", ["새 경고"]]);
    assert.equal(dayKcal(result.days[0]), 650);
    assert.deepEqual(shoppingList(result, [item("두부"), item("계란")], TODAY), [{ name: "대파", count: 1 }]);
    assert.equal(result.conditions.allergies, "땅콩");
    assert.deepEqual([result.suggestion, result.history], [plan.suggestion, plan.history]);
  });

  test("refuses past or missing slots", () => {
    for (const extra of [{ today: TOMORROW }, { slot: "아침" }, { date: "2026-12-09" }]) {
      assert.throws(() => replaceMeal(week(), { ...request, ...extra }), /자리/);
    }
    assert.throws(() => replaceMeal(null, request), /자리/);
  });
});

describe("past plans", () => {
  test("keeps the five most recent replaced plans, newest first, without nesting", () => {
    let plan = replacePlan(null, week("0"));
    assert.equal(plan.history, undefined);
    for (let i = 1; i <= 7; i++) plan = replacePlan({ ...plan, suggestion: { id: "s" } }, week(String(i)));
    assert.deepEqual(pastPlans(plan).map((past) => past.days[0].meals[0].name),
      ["6 점심", "5 점심", "4 점심", "3 점심", "2 점심"]);
    assert.ok(pastPlans(plan).every((past) => !("history" in past) && !("suggestion" in past)));
    assert.equal(plan.suggestion, undefined);
  });

  test("a suggestion-only record is not a past plan, and broken entries are not shown", () => {
    assert.equal(replacePlan({ days: [], suggestion: {} }, week()).history, undefined);
    assert.deepEqual(pastPlans({ history: [null, { days: [] }, { days: [{ date: TODAY, meals: [{}] }] }] }), []);
    assert.deepEqual(pastPlans({ history: "x" }), []);
    assert.deepEqual(pastPlans(null), []);
    assert.equal(parseState(JSON.stringify({ plan: replacePlan(week("옛"), week()) })).plan.history.length, 1);
  });

  test("placing a suggestion is not a new past plan, unless it replaces a finished one", () => {
    const suggestion = { id: "s1", date: TODAY, conditions: { allergies: "" }, meal: dish("저녁", "추천") };
    const place = (plan) => placeSuggestion(plan, suggestion, { date: TODAY, slot: "저녁", today: TODAY, ingredients: [], allergies: "" });
    const current = replacePlan(week("옛"), week());
    assert.deepEqual(place(current).history, current.history);
    assert.equal(place(week()).history, undefined, "앞으로의 식단에 넣으면 부분 변경이에요");
    const finished = { ...week("끝난"), days: [{ date: "2026-12-01", meals: [dish("저녁", "끝난 저녁")] }] };
    assert.deepEqual(pastPlans(place(finished)).map(names), [["끝난 저녁"]]);
  });
});

// ---------- POST /api/plan/swap (로그인 없는 모의 모드) ----------

const servers = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));
async function start(client = createMockClient({ delayMs: 0 })) {
  const server = http.createServer(createApp({ client, mock: true, offlineMock: true, now: () => NOW }));
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (body) => {
    const response = await fetch(`${base}/api/plan/swap`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

function replying(...mealNames) {
  const calls = [];
  const stream = (params) => {
    calls.push(params);
    const name = mealNames[Math.min(calls.length, mealNames.length) - 1];
    const data = JSON.parse(params.messages[0].content[0].text);
    return { finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({
      days: [{ date: data.dates[0], meals: [{ name, usedIngredients: ["두부"], missingIngredients: [], steps: ["끓여요."], cookMinutes: 30, kcal: 300 }] }],
      notes: "",
    }) }] }) };
  };
  return { calls, beta: { messages: { stream } } };
}

const swapBody = (extra = {}, conditions = {}) => ({
  startDate: TODAY, date: TOMORROW, slot: "점심", current: "두부조림",
  ingredients: [item("두부", TODAY), item("우유", "2026-12-01")],
  conditions: { allergies: "땅콩", dislikes: "고수", notes: "국물", maxMinutes: 20, days: 1, mealsPerDay: 1, ...conditions },
  ...extra,
});

describe("POST /api/plan/swap", () => {
  test("asks once for that date and slot with the same rules as a plan", async () => {
    const client = replying("두부국");
    const swap = await start(client);
    const result = await swap(swapBody());
    assert.equal(result.status, 200, result.body.error);
    assert.equal(client.calls.length, 1);
    const [data, avoid] = client.calls[0].messages[0].content;
    const sent = JSON.parse(data.text);
    assert.deepEqual([sent.dates, sent.mealSlots, sent.allergies, sent.dislikes, sent.notes],
      [[TOMORROW], ["점심"], ["땅콩"], "고수", "국물"]);
    assert.deepEqual(sent.ingredients.map((i) => i.name), ["두부"], "지난 재료는 보내지 않아요");
    assert.match(avoid.text, /\["두부조림"\]/);
    assert.deepEqual([result.body.meal.name, result.body.meal.slot, result.body.allergies], ["두부국", "점심", "땅콩"]);
    assert.deepEqual(result.body.meal.warnings,
      ["'두부'은(는) 이 날짜에는 유통기한이 지나요.", "설정한 최대 조리 시간(20분)을 넘어요."]);
  });

  test("returns no meal on an allergy violation or the same menu", async () => {
    const violating = replying("땅콩 두부조림");
    const refused = await (await start(violating))(swapBody());
    assert.deepEqual([refused.status, refused.body.meal, violating.calls.length], [502, undefined, 2]);
    assert.match(refused.body.error, /알레르기/);
    const same = await (await start(replying("두부 조림")))(swapBody());
    assert.deepEqual([same.status, same.body.meal], [502, undefined]);
    assert.match(same.body.error, /같은 메뉴/);
  });

  test("rejects past dates and unknown slots without calling the AI", async () => {
    const client = replying("두부국");
    const swap = await start(client);
    for (const extra of [{ date: "2026-12-03" }, { date: "x" }, { slot: "야식" }, { current: "" }]) {
      assert.equal((await swap(swapBody(extra))).status, 400, JSON.stringify(extra));
    }
    assert.equal(client.calls.length, 0);
  });

  test("mock mode returns a different menu", async () => {
    const swap = await start();
    const result = await swap(swapBody({ current: "(예시) 두부 볶음", ingredients: [item("두부")] }));
    assert.equal(result.status, 200, result.body.error);
    assert.notEqual(result.body.meal.name, "(예시) 두부 볶음");
  });
});
