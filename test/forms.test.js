// public/app.js 를 가짜 화면에서 실행해, 입력칸의 저장과 재료 확인, 식단을 바꾸기 전의 확인창을 봐요.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { localDay } from "../public/lib.js";

function fakeElement(name = "") {
  const fields = new Map();
  const element = {
    name, value: "", textContent: "", className: "", hidden: false, dataset: {}, options: [], children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute() {}, removeAttribute() {}, scrollIntoView() {},
  };
  element.elements = new Proxy({}, {
    get: (_, key) => fields.get(key) ?? fields.set(key, fakeElement(key)).get(key),
  });
  return element;
}

const nodes = new Map();
const $ = (selector) => nodes.get(selector) ?? nodes.set(selector, fakeElement()).get(selector);
const tabs = Object.fromEntries(["fridge", "plan", "my", "shopping"].map((tab) => [tab, Object.assign(fakeElement(), { dataset: { tab } })]));
const openConditions = Object.assign(fakeElement(), { dataset: { go: "conditions" } });

const saved = [];
const stored = { ingredients: [], conditions: { allergies: "땅콩, 새우", dislikes: "", notes: "" }, reviewed: false, plan: null };
const status = { authRequired: true, authenticated: true, status: "approved", accountId: "me" };
const planRequests = [];
const confirms = [];
let answer = true;
const swapRequests = [];
let swapReply;
let nextPlanDate = localDay();
const planOn = (date) => ({
  days: [{ date, meals: [{ slot: "저녁", name: "계란찜", usedIngredients: [], missingIngredients: [], steps: [], warnings: [] }] }],
});

Object.assign(globalThis, {
  location: { pathname: "/", search: "" },
  window: { scrollTo() {}, addEventListener() {} },
  document: {
    hidden: false,
    querySelector: $,
    querySelectorAll: (selector) => (selector === "[data-tab]" ? Object.values(tabs) : selector === "[data-go]" ? [openConditions] : []),
    createElement: () => fakeElement(),
    addEventListener() {},
  },
  confirm: (message) => {
    confirms.push(message);
    return answer;
  },
  fetch: async (path, options = {}) => {
    if (path === "/api/plan") {
      planRequests.push(JSON.parse(options.body));
      return { status: 200, json: async () => planOn(nextPlanDate) };
    }
    if (path === "/api/plan/swap") {
      swapRequests.push(JSON.parse(options.body));
      return swapReply;
    }
    if (path === "/api/state" && options.method === "POST") saved.push(JSON.parse(options.body));
    return { status: 200, json: async () => (path === "/api/status" ? status : path === "/api/state" ? stored : {}) };
  },
});

await import("../public/app.js");
await sleep(20);

const form = $("#conditions-form");
const myForm = $("#my-form");
const type = (target, field, value) => {
  const input = target.elements[field];
  input.value = value;
  target.oninput({ target: input });
};
const lastSaved = async () => {
  await sleep(300);
  return saved.at(-1).conditions;
};

test("마이 화면은 조건 화면에서 바꾼 알레르기를 보여주고 되돌리지 않아요", async () => {
  openConditions.onclick();
  type(form, "allergies", "땅콩, 새우, 우유");
  tabs.my.onclick();
  assert.equal(myForm.elements.allergies.value, "땅콩, 새우, 우유");
  type(myForm, "dislikes", "고수");
  assert.deepEqual(
    [(await lastSaved()).allergies, saved.at(-1).conditions.dislikes],
    ["땅콩, 새우, 우유", "고수"],
  );
});

test("조건 화면과 요청 칸도 최신 값을 보여줘요", async () => {
  tabs.my.onclick();
  type(myForm, "allergies", "우유");
  openConditions.onclick();
  assert.deepEqual([form.elements.allergies.value, form.elements.dislikes.value], ["우유", "고수"]);
  type(form, "notes", "국물");
  tabs.fridge.onclick();
  assert.equal($("#today-request").value, "국물");
  $("#today-request").oninput({ target: { value: "매콤하게" } });
  openConditions.onclick();
  assert.equal(form.elements.notes.value, "매콤하게");
  const conditions = await lastSaved();
  assert.deepEqual([conditions.allergies, conditions.dislikes, conditions.notes], ["우유", "고수", "매콤하게"]);
});

test("한 칸을 고치면 그 칸만 저장해서, 다른 칸에 남은 오래된 값이 덮어쓰지 않아요", async () => {
  for (const [target, field] of [[myForm, "dislikes"], [form, "notes"]]) {
    tabs.my.onclick();
    type(myForm, "allergies", "우유, 잣");
    target.elements.allergies.value = "오래된 값";
    type(target, field, "가지");
    assert.equal((await lastSaved()).allergies, "우유, 잣");
  }
});

test("숫자 칸은 숫자로 저장하고 비우면 기본값이에요", async () => {
  openConditions.onclick();
  type(form, "days", "5");
  type(form, "maxMinutes", "30");
  let conditions = await lastSaved();
  assert.deepEqual([conditions.days, conditions.maxMinutes, conditions.allergies], [5, 30, "우유, 잣"]);
  type(form, "days", "");
  type(form, "maxMinutes", "");
  conditions = await lastSaved();
  assert.deepEqual([conditions.days, conditions.maxMinutes], [3, null]);
});

const find = (node, match) => {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  for (const child of node.children) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
};
const card = () => $("#ingredient-list").children[0];
const field = (match) => find(card(), match);
const enter = (input, value) => {
  input.value = value;
  input.oninput({ target: input });
};
const addIngredient = (name) => {
  $("#add-name").value = name;
  $("#add-form").onsubmit({ preventDefault() {} });
};
const lastState = async () => {
  await sleep(300);
  return saved.at(-1);
};
/** 재료 하나만 두고 '확인 완료'까지 해요. */
const reviewedList = async (name) => {
  answer = true;
  $("#clear-ingredients").onclick();
  addIngredient(name);
  $("#confirm-ingredients").onclick();
  assert.equal((await lastState()).reviewed, true);
};
const makePlan = async () => {
  confirms.length = 0;
  planRequests.length = 0;
  await form.onsubmit({ preventDefault() {} });
};

test("확인한 목록은 유통기한만 고치면 다시 확인하지 않고, 새 날짜를 식단에 보내요", async () => {
  await reviewedList("계란");
  for (const expiry of ["2000-01-01", "", "2999-01-01"]) {
    enter(field((node) => node.type === "date"), expiry);
    const state = await lastState();
    assert.deepEqual([state.reviewed, state.ingredients[0].expiry, state.ingredients[0].estimated], [true, expiry, undefined]);
    assert.equal($("#review").hidden, true);
  }
  await makePlan();
  assert.equal(planRequests[0].ingredients[0].expiry, "2999-01-01");
});

test("'예상 기한 넣기'도 유통기한만 바꾸므로 확인한 상태를 지켜요", async () => {
  await reviewedList("두부");
  enter(field((node) => node.type === "date"), "");
  field((node) => node.className === "estimate").onclick();
  const state = await lastState();
  assert.deepEqual([state.reviewed, state.ingredients[0].estimated], [true, true]);
});

test("이름·수량을 고치거나 재료를 더하고 지우면 다시 확인해요", async () => {
  const edits = {
    이름: () => enter(field((node) => node.ariaLabel === "재료 이름"), "메추리알"),
    수량: () => enter(field((node) => node.ariaLabel === "수량"), "2개"),
    추가: () => addIngredient("우유"),
    삭제: () => field((node) => node.textContent === "삭제").onclick(),
  };
  for (const [label, edit] of Object.entries(edits)) {
    await reviewedList("계란");
    edit();
    assert.equal((await lastState()).reviewed, false, label);
  }
});

test("확인하지 않은 목록은 유통기한을 고쳐도 확인한 것으로 바뀌지 않아요", async () => {
  await reviewedList("계란");
  addIngredient("우유");
  enter(field((node) => node.type === "date"), "2999-01-01");
  assert.equal((await lastState()).reviewed, false);
});

test("앞으로의 식단이 없거나 지난 식단만 있으면 묻지 않고 만들어요", async () => {
  await reviewedList("계란");
  nextPlanDate = "2000-01-01";
  await makePlan(); // 앞 테스트에서 만든 식단을 지난 식단으로 바꿔요.
  nextPlanDate = localDay();
  await makePlan();
  assert.deepEqual([confirms.length, planRequests.length], [0, 1]);
});

test("앞으로의 식단이 있으면 AI 호출 전에 묻고, 취소하면 아무것도 바꾸지 않아요", async () => {
  await reviewedList("계란");
  answer = true;
  await makePlan(); // 오늘 끼니가 있는 식단을 만들어 둬요.
  await sleep(300);
  const before = saved.length;
  const shown = $("#plan").children;
  answer = false;
  await makePlan();
  await sleep(300);
  assert.equal(confirms.length, 1);
  assert.match(confirms[0], /직접 넣은 끼니 포함.*새 식단으로 바뀌/);
  assert.deepEqual([planRequests.length, saved.length], [0, before]);
  assert.equal($("#plan").children, shown);

  answer = true;
  await makePlan();
  assert.deepEqual([confirms.length, planRequests.length], [1, 1]);
});

test("알레르기 칸 아래에 어떻게 읽었는지 보여줘요", () => {
  tabs.my.onclick();
  type(myForm, "allergies", "새우랑 키위");
  for (const selector of ["#allergy-hint", "#my-allergy-hint"]) {
    assert.match($(selector).textContent, /검사하는 단어: 새우, 키위/);
    assert.equal($(selector).hidden, false);
  }
  type(myForm, "allergies", "");
  assert.equal($("#my-allergy-hint").hidden, true);
});

const textOf = (node) => (typeof node === "string" ? node : [node.textContent, ...node.children.map(textOf)].join(" "));
const button = (root, label) => find(root, (node) => node.textContent === label && node.onclick);

test("'다른 메뉴'는 그 끼니만 바꾸고, 실패하면 그대로 두며, 새로 살 것의 체크를 풀어요", async () => {
  await reviewedList("계란");
  nextPlanDate = localDay();
  answer = true;
  await makePlan();
  find($("#plan"), (node) => node.className === "meal-row").onclick();

  swapReply = { status: 502, json: async () => ({ error: "같은 메뉴가 다시 나왔어요." }) };
  await button($("#meal"), "다른 메뉴").onclick();
  assert.match($("#message").textContent, /같은 메뉴.*그대로/);
  assert.match(textOf($("#meal")), /계란찜/);
  const [sent] = swapRequests;
  assert.deepEqual([sent.date, sent.slot, sent.current, sent.conditions.days, sent.conditions.mealsPerDay],
    [localDay(), "저녁", "계란찜", 1, 1]);

  const next = { ...planOn(localDay()), history: [planOn("2000-01-01")] }; // 서버는 지난 식단을 그대로 돌려줘요.
  Object.assign(next.days[0].meals[0], { name: "파전", missingIngredients: ["대파"] });
  swapReply = { status: 200, json: async () => ({ plan: next }) };
  await button($("#meal"), "다른 메뉴").onclick();
  assert.match(textOf($("#meal")), /파전/);
  assert.match($("#message").textContent, /'계란찜' 대신 '파전'/);
});

test("마이에서 지난 식단을 볼 수 있고, '다른 메뉴'는 지난 식단을 늘리지 않아요", async () => {
  tabs.my.onclick();
  const shown = textOf($("#history"));
  assert.match(shown, /지난 식단/);
  assert.match(shown, /계란찜/);
  const count = () => $("#history").children.filter((node) => node.className === "card").length;
  const before = count();
  assert.equal(before, 1);
  await makePlan(); // 파전이 든 식단이 지난 식단이 돼요.
  tabs.my.onclick();
  assert.equal(count(), 2);
  assert.match(textOf($("#history").children[1]), /파전/);
});

test("장보기 상품 조회에 계정 헤더를 보내고 조건을 바꾸면 이전 응답을 표시하지 않아요", async (t) => {
  await reviewedList("계란");
  const plan = planOn(localDay());
  plan.days[0].meals[0].missingIngredients = ["두부"];
  const originalFetch = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, "fetch", (path, options) => {
    if (path === "/api/plan") return Promise.resolve({ status: 200, json: async () => plan });
    if (path !== "/api/shopping/product") return originalFetch(path, options);
    return new Promise((resolve) => requests.push({ options, resolve }));
  });
  await makePlan();
  tabs.shopping.onclick();

  const list = $("#shopping-list");
  const select = find(list, (node) => node.ariaLabel === "두부 검색 조건");
  const lookup = button(list, "상품 찾기");
  const result = find(list, (node) => node.ariaLive === "polite");
  const initialMessage = result.textContent;
  select.value = "price";
  const first = lookup.onclick();
  assert.equal(lookup.disabled, true);
  const [{ options, resolve }] = requests;
  assert.equal(options.method, "POST");
  assert.equal(options.headers["X-Fridge-Account"], status.accountId);
  assert.deepEqual(JSON.parse(options.body), { name: "두부", preference: "price" });

  select.value = "organic";
  select.onchange();
  assert.equal(options.signal.aborted, true);
  const response = { status: 200, json: async () => ({
    configured: true, product: { name: "유기농 두부", price: 3200, inStock: true, url: "https://example.com/tofu" },
  }) };
  resolve(response);
  await first;
  assert.equal(result.textContent, initialMessage);
  assert.equal(result.children.length, 0);
  assert.equal(lookup.disabled, false);

  const second = lookup.onclick();
  assert.deepEqual(JSON.parse(requests[1].options.body), { name: "두부", preference: "organic" });
  requests[1].resolve(response);
  await second;
  assert.deepEqual(result.children.slice(0, 3).map((node) => node.textContent), ["유기농 두부", "3,200원", "재고 있음"]);
});
