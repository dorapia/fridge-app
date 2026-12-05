// 두 계정(초대한 사람과 멤버) 시나리오: PGlite + 모의 OAuth 로 실제 API 를 불러요.
import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay } from "../src/dates.js";
import { hashToken } from "../src/share.js";
import { fixture } from "./fixture.js";

const today = localDay(new Date());
const requests = [];
// 받은 조건을 기록하고, 요청한 날짜마다 두부조림 한 끼를 돌려주는 가짜 AI
const stream = (params) => {
  const input = params.messages[0].content;
  const data = JSON.parse(input[0].text);
  requests.push(data);
  const payload = {
    days: data.dates.map((date) => ({
      date,
      meals: data.mealSlots.map(() => ({
        name: "두부조림", steps: ["끓여요."], usedIngredients: ["두부"], missingIngredients: ["대파"], cookMinutes: 15, kcal: 400,
        amounts: [{ name: "두부", quantity: 0.5, unit: "모" }], carbsG: 30, proteinG: 20, fatG: 10,
      })),
    })),
    notes: "",
  };
  return { finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(payload) }] }) };
};

async function group(t) {
  const env = await fixture(t, { globalLimit: 50, stream });
  const { browser, accounts } = env;
  const actor = async (provider, code) => {
    const session = browser();
    const { accountId } = await session.signin(provider, code);
    await accounts.changeStatus(accountId, "approve");
    await accounts.changeAiSettings(accountId, { enabled: true, dailyLimit: 50 });
    const call = (path, { method = "GET", body } = {}) => session.request(path, { method, body, accountId });
    return {
      id: accountId, session,
      get: async (path) => call(path),
      post: (path, body = {}) => call(path, { method: "POST", body }),
      json: async (path, body) => (await (body === undefined ? call(path) : call(path, { method: "POST", body }))).json(),
    };
  };
  const owner = await actor("google", "owner");
  const member = await actor("kakao", "kakao");
  const outsider = await actor("naver", "naver");
  return { ...env, owner, member, outsider };
}

const tokenOf = (url) => new URL(url).hash.slice(1);
const draft = (extra = {}) => ({
  ingredients: [{ name: "두부", quantity: "1모" }], conditions: {}, reviewed: true, checked: [], ...extra,
});

test("invite links are random, hashed, single-use, expiring, replaceable and cancellable", async (t) => {
  const { owner, member, outsider, db } = await group(t);
  const { url, expiresAt } = await owner.json("/api/share/invite", {});
  assert.match(url, /\/join#[A-Za-z0-9_-]{43}$/);
  assert.ok(new Date(expiresAt) > new Date());
  const token = tokenOf(url);
  const { rows } = await db.query("select token_hash from fridge_private.share_invites");
  assert.deepEqual(rows.map((row) => row.token_hash), [hashToken(token)]);
  assert.ok(!JSON.stringify(rows).includes(token), "토큰 원문은 저장하지 않아요");

  assert.equal((await owner.post("/api/share/invite/preview", { token })).status, 400);
  const preview = await member.json("/api/share/invite/preview", { token });
  assert.deepEqual(preview, { ownerName: "관리자", fridge: true, plan: true, memberCount: 0 });
  assert.equal((await member.post("/api/share/invite/preview", { token: "x" + token.slice(1) })).status, 404);
  assert.equal((await member.post("/api/share/invite/preview", { token: "short" })).status, 404);

  assert.equal((await member.post("/api/share/invite/accept", { token })).status, 200);
  assert.equal((await outsider.post("/api/share/invite/accept", { token })).status, 410, "한 번만 쓸 수 있어요");

  // 새 링크를 만들면 쓰지 않은 이전 링크는 취소돼요.
  const first = tokenOf((await owner.json("/api/share/invite", {})).url);
  const second = tokenOf((await owner.json("/api/share/invite", {})).url);
  assert.equal((await outsider.post("/api/share/invite/preview", { token: first })).status, 404);
  assert.equal((await outsider.post("/api/share/invite/preview", { token: second })).status, 200);
  assert.equal((await owner.post("/api/share/invite/cancel")).status, 200);
  assert.equal((await outsider.post("/api/share/invite/accept", { token: second })).status, 404);
  assert.equal((await owner.json("/api/share")).invite, null);

  const third = tokenOf((await owner.json("/api/share/invite", {})).url);
  await db.query("update fridge_private.share_invites set expires_at = now() - interval '1 minute' where token_hash = $1", [hashToken(third)]);
  assert.equal((await outsider.post("/api/share/invite/accept", { token: third })).status, 410);
});

test("pending and blocked accounts cannot use invites or shared data", async (t) => {
  const { owner, member, accounts, browser } = await group(t);
  const token = tokenOf((await owner.json("/api/share/invite", {})).url);
  const waiting = browser();
  const pending = await waiting.signin("google", "pending-google");
  assert.equal(pending.status, "pending");
  assert.equal((await waiting.request("/api/share/invite/accept", {
    method: "POST", body: { token }, accountId: pending.accountId,
  })).status, 403);
  assert.equal((await member.post("/api/share/invite/accept", { token })).status, 200);
  await accounts.changeStatus(member.id, "block");
  for (const path of ["/api/share", "/api/share/view", "/api/share/messages"]) assert.equal((await member.get(path)).status, 403);
  await accounts.changeStatus(member.id, "approve");
  assert.equal((await member.get("/api/share/view")).status, 200);
  // 초대한 사람을 이용할 수 없으면 공유도 멈춰요.
  await accounts.changeStatus(owner.id, "block");
  assert.equal((await member.get("/api/share/view")).status, 403);
  assert.equal((await member.get("/api/share/messages")).status, 403);
});

test("members read only the shared scope of the owner's fridge and plan", async (t) => {
  const { owner, member, outsider } = await group(t);
  await owner.post("/api/state", draft({ ingredients: [{ name: "두부", quantity: "1모", expiry: today }] }));
  assert.equal((await owner.post("/api/plan", {
    startDate: today, ingredients: [{ name: "두부" }], conditions: { days: 2, mealsPerDay: 1, servings: 1 },
  })).status, 200);
  await member.post("/api/state", draft({ ingredients: [{ name: "김치" }] }));
  assert.equal((await member.get("/api/share/view")).status, 403, "그룹에 들어가기 전");
  const token = tokenOf((await owner.json("/api/share/invite", {})).url);
  await member.post("/api/share/invite/accept", { token });

  const view = await member.json("/api/share/view");
  assert.deepEqual(view.ingredients, [{ name: "두부", quantity: "1모", expiry: today }]);
  assert.equal(view.mealPlan.days.length, 2);
  assert.equal(view.mealPlan.history, undefined);
  assert.equal(view.ownerName, "관리자");
  // 멤버의 저장값은 그대로 멤버 것이에요.
  assert.equal((await member.json("/api/state")).ingredients[0].name, "김치");

  assert.equal((await member.post("/api/share/settings", { fridge: false, plan: false })).status, 403);
  assert.equal((await owner.post("/api/share/settings", { fridge: false, plan: true })).status, 200);
  const limited = await member.json("/api/share/view");
  assert.deepEqual([limited.ingredients, limited.mealPlan.days.length], [null, 2]);
  await owner.post("/api/share/settings", { fridge: true, plan: false });
  assert.equal((await member.json("/api/share/view")).mealPlan, null);

  // 그룹 밖 사람과 소유자 자신은 공유 보기를 쓰지 않아요.
  assert.equal((await outsider.get("/api/share/view")).status, 403);
  assert.equal((await outsider.get("/api/share/messages")).status, 403);
  assert.equal((await owner.get("/api/share/view")).status, 400);

  const overview = await member.json("/api/share");
  assert.deepEqual([overview.role, overview.members.map((person) => [person.name, person.owner, person.me])],
    ["member", [["관리자", true, false], ["카카오 사용자", false, true]]]);
  assert.equal(overview.invite, null);

  assert.equal((await owner.post(`/api/share/members/${member.id}/remove`)).status, 200);
  assert.equal((await member.get("/api/share/view")).status, 403);
  assert.equal((await owner.post(`/api/share/members/${member.id}/remove`)).status, 409);
});

test("an account belongs to one group at a time and members can leave", async (t) => {
  const { owner, member, outsider } = await group(t);
  await member.post("/api/share/invite/accept", { token: tokenOf((await owner.json("/api/share/invite", {})).url) });
  assert.equal((await member.post("/api/share/invite", {})).status, 409, "멤버는 따로 초대하지 못해요");
  const other = tokenOf((await outsider.json("/api/share/invite", {})).url);
  assert.equal((await member.post("/api/share/invite/accept", { token: other })).status, 409);
  assert.equal((await owner.post("/api/share/invite/accept", { token: other })).status, 409, "멤버가 있는 소유자");
  assert.equal((await member.post("/api/share/leave")).status, 200);
  assert.equal((await member.post("/api/share/leave")).status, 409);
  assert.equal((await member.json("/api/share")).role, "none");
  assert.equal((await member.post("/api/share/invite/accept", { token: other })).status, 200);
  assert.equal((await member.json("/api/share")).ownerName, "네이버 사용자");
});

test("shared meals apply every member's allergies and dislikes only when cooking together", async (t) => {
  const { owner, member } = await group(t);
  await member.post("/api/share/invite/accept", { token: tokenOf((await owner.json("/api/share/invite", {})).url) });
  await owner.post("/api/state", draft({ conditions: { allergies: "새우", dislikes: "가지" } }));
  await member.post("/api/state", draft({ conditions: { allergies: "땅콩", dislikes: "고수" } }));
  const ask = (servings) => owner.post("/api/plan", {
    startDate: today, ingredients: [{ name: "두부" }], conditions: { days: 1, mealsPerDay: 1, servings }, suggestion: true,
  });
  requests.length = 0;
  assert.equal((await ask(1)).status, 200);
  assert.deepEqual([requests[0].allergies, requests[0].dislikes, requests[0].servings], [["새우"], "가지", 1]);
  assert.equal((await ask(2)).status, 200);
  assert.deepEqual([requests[1].allergies.sort(), requests[1].dislikes, requests[1].servings], [["땅콩", "새우"], "가지, 고수", 2]);
  assert.equal((await ask(null)).status, 200, "비우면 그룹 인원수");
  assert.equal(requests[2].servings, 2);
  const { suggestion } = await (await ask(2)).json();
  assert.equal(suggestion.meal.servings, 2);
  assert.deepEqual(suggestion.meal.amounts, [{ name: "두부", quantity: 0.5, unit: "모" }]);
  assert.deepEqual(suggestion.meal.nutrition, { carbs: 30, protein: 20, fat: 10 });
  assert.equal(suggestion.conditions.allergies, "새우, 땅콩");
  const overview = await member.json("/api/share");
  assert.deepEqual(overview.members.map((person) => [person.allergies, person.dislikes]), [["새우", "가지"], ["땅콩", "고수"]]);
});

test("chat: escaped plain text, limits, likes, attached menus and choosing a shared meal", async (t) => {
  const { owner, member, outsider, db } = await group(t);
  await member.post("/api/share/invite/accept", { token: tokenOf((await owner.json("/api/share/invite", {})).url) });
  await owner.post("/api/state", draft());
  await member.post("/api/state", draft());

  assert.equal((await member.post("/api/share/messages", { text: "  " })).status, 400);
  assert.equal((await member.post("/api/share/messages", { text: "가".repeat(301) })).status, 400);
  assert.equal((await outsider.post("/api/share/messages", { text: "안녕" })).status, 403);
  const html = "<img src=x onerror=alert(1)>";
  assert.equal((await member.post("/api/share/messages", { text: html })).status, 200);

  // 멤버가 받은 추천을 붙여 보내요. 붙일 메뉴는 서버에 저장된 값에서 가져와요.
  const { suggestion } = await member.json("/api/plan", {
    startDate: today, ingredients: [{ name: "두부" }], conditions: { days: 1, mealsPerDay: 1, servings: 2 }, suggestion: true,
  });
  assert.equal((await member.post("/api/share/messages", {
    text: "이거 먹고 싶어요!", meal: { source: "suggestion", id: "other", today },
  })).status, 409);
  const sent = await member.json("/api/share/messages", {
    text: "이거 먹고 싶어요!", meal: { source: "suggestion", id: suggestion.id, today, servings: 2 },
  });
  let { messages } = await owner.json("/api/share/messages");
  assert.deepEqual(messages.map((message) => [message.body, message.author, message.mine]),
    [[html, "카카오 사용자", false], ["이거 먹고 싶어요!", "카카오 사용자", false]]);
  assert.deepEqual([messages[1].meal.name, messages[1].meal.servings, messages[1].meal.steps], ["두부조림", 2, ["끓여요."]]);

  assert.equal((await owner.post(`/api/share/messages/${sent.id}/like`, { liked: true })).status, 200);
  assert.equal((await member.post(`/api/share/messages/${sent.id}/like`, { liked: true })).status, 200);
  assert.equal((await owner.post(`/api/share/messages/${sent.id}/like`, { liked: true })).status, 200, "두 번 눌러도 1개");
  ({ messages } = await member.json("/api/share/messages"));
  assert.deepEqual([messages[1].likes, messages[1].liked], [2, true]);
  await member.post(`/api/share/messages/${sent.id}/like`, { liked: false });
  ({ messages } = await member.json("/api/share/messages"));
  assert.deepEqual([messages[1].likes, messages[1].liked], [1, false]);
  assert.equal((await outsider.post(`/api/share/messages/${sent.id}/like`, { liked: true })).status, 403);

  // 함께 먹을 메뉴로 정하면 소유자 식단의 그 칸만 바뀌어요.
  const choose = (actor, body) => actor.post(`/api/share/messages/${sent.id}/choose`, { today, ...body });
  assert.equal((await choose(member, { date: today, slot: "야식" })).status, 400);
  assert.equal((await choose(member, { date: "2000-01-01", slot: "저녁" })).status, 400);
  assert.equal((await choose(outsider, { date: today, slot: "저녁" })).status, 403);
  assert.equal((await choose(member, { date: today, slot: "저녁" })).status, 200);
  const ownerPlan = (await owner.json("/api/state")).plan;
  assert.deepEqual(ownerPlan.days.map((day) => [day.date, day.meals.map((meal) => [meal.slot, meal.name, meal.servings])]),
    [[today, [["저녁", "두부조림", 2]]]]);
  assert.equal((await member.json("/api/state")).plan.days.length, 0, "멤버의 식단은 그대로예요");

  await owner.post("/api/share/settings", { fridge: true, plan: false });
  assert.equal((await choose(member, { date: today, slot: "점심" })).status, 403);
  await owner.post("/api/share/settings", { fridge: true, plan: true });
  // 멤버 중 한 명이라도 알레르기가 있으면 서버가 막아요.
  await owner.post("/api/state", draft({ conditions: { allergies: "두부" } }));
  const refused = await choose(member, { date: today, slot: "점심" });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /알레르기/);
  await owner.post("/api/state", draft({ conditions: { dislikes: "대파" } }));
  assert.equal((await choose(member, { date: today, slot: "점심" })).status, 409);

  // 빈도 제한
  await db.query("delete from fridge_private.share_messages");
  for (let i = 0; i < 10; i++) assert.equal((await owner.post("/api/share/messages", { text: `메시지 ${i}` })).status, 200);
  assert.equal((await owner.post("/api/share/messages", { text: "하나 더" })).status, 429);
});

test("deleting an account cleans up groups, memberships, messages, likes and invites", async (t) => {
  const { owner, member, outsider, db, accounts } = await group(t);
  const count = async (table) => (await db.query(`select count(*)::int as n from fridge_private.${table}`)).rows[0].n;
  await member.post("/api/share/invite/accept", { token: tokenOf((await owner.json("/api/share/invite", {})).url) });
  await owner.json("/api/share/invite", {});
  const { id } = await member.json("/api/share/messages", { text: "안녕" });
  await owner.json("/api/share/messages", { text: "반가워요" });
  await owner.post(`/api/share/messages/${id}/like`, { liked: true });
  await member.post(`/api/share/messages/${id}/like`, { liked: true });

  // 멤버가 탈퇴하면 멤버 관계와 그 사람의 메시지·좋아요가 지워져요.
  assert.equal((await member.post("/api/account/delete")).status, 200);
  assert.deepEqual([await count("share_members"), await count("share_messages"), await count("share_likes")], [0, 1, 0]);

  // 초대한 사람이 관리자 삭제되면 그룹과 초대, 남은 메시지도 지워져요.
  const again = tokenOf((await owner.json("/api/share/invite", {})).url);
  await outsider.post("/api/share/invite/accept", { token: again });
  await outsider.json("/api/share/messages", { text: "저도 왔어요" });
  await accounts.remove(owner.id);
  for (const table of ["share_groups", "share_members", "share_invites", "share_messages", "share_likes"]) {
    assert.equal(await count(table), 0, table);
  }
  assert.equal((await outsider.json("/api/share")).role, "none");
});

test("moving a meal keeps the slot, refuses occupied dates and only touches my plan", async (t) => {
  const { owner } = await group(t);
  await owner.post("/api/state", draft());
  await owner.post("/api/plan", { startDate: today, ingredients: [{ name: "두부" }], conditions: { days: 2, mealsPerDay: 1 } });
  const { plan } = await owner.json("/api/state");
  const [first, second] = plan.days.map((day) => day.date);
  const move = (body) => owner.post("/api/plan/move", { fromDate: first, slot: "저녁", today, name: "두부조림", ...body });
  assert.equal((await move({ toDate: second })).status, 409);
  assert.equal((await move({ toDate: second, name: "다른 메뉴" })).status, 409);
  assert.equal((await move({ toDate: "2000-01-01" })).status, 409);
  assert.equal((await move({ slot: "야식", toDate: second })).status, 400);
  const target = localDay(new Date(Date.now() + 5 * 86_400_000));
  const moved = await (await move({ toDate: target })).json();
  assert.deepEqual(moved.plan.days.map((day) => day.date), [second, target]);
  assert.deepEqual((await owner.json("/api/state")).plan.days.map((day) => day.date), [second, target]);
});
