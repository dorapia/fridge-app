// public/app.js 를 가짜 화면에서 실행해, 입력칸의 저장, 재료 표와 재료 확인, 식단을 바꾸기 전의 확인창, 장보기 조회를 봐요.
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
const tabs = Object.fromEntries(["fridge", "plan", "shopping", "chat", "my"].map((tab) => [tab, Object.assign(fakeElement(), { dataset: { tab } })]));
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
  location: { pathname: "/", search: "", hash: "" },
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
    const replies = {
      "/api/status": status,
      "/api/state": stored,
      "/api/share": { role: "none", members: [{ id: "me", name: "나", me: true, owner: true }], invite: null },
    };
    return { status: 200, json: async () => replies[path] ?? {} };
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
const lastState = async () => {
  await sleep(300);
  return saved.at(-1);
};
const lastSaved = async () => (await lastState()).conditions;
const submit = (target) => target.onsubmit({ preventDefault() {} });

test("조건 화면은 고친 칸만 저장하고, 숫자 칸은 비우면 기본값이에요", async () => {
  openConditions.onclick();
  type(form, "notes", "국물");
  type(form, "days", "5");
  type(form, "maxMinutes", "30");
  let conditions = await lastSaved();
  assert.deepEqual([conditions.notes, conditions.days, conditions.maxMinutes, conditions.allergies], ["국물", 5, 30, "땅콩, 새우"]);
  type(form, "days", "");
  type(form, "maxMinutes", "");
  conditions = await lastSaved();
  assert.deepEqual([conditions.days, conditions.maxMinutes], [3, null]);
});

test("인원수는 기본값(나와 공유 멤버)과 같으면 비워 두고, 다르면 저장해요", async () => {
  openConditions.onclick();
  assert.equal(form.elements.servings.value, "1");
  type(form, "servings", "3");
  assert.equal((await lastSaved()).servings, 3);
  type(form, "servings", "1");
  assert.equal((await lastSaved()).servings, null);
  type(form, "servings", "99"); // 범위를 벗어나면 저장하지 않아요.
  assert.equal(form.elements.servings.value, "99");
});

test("오늘 요청 칸과 조건 화면의 추가 요청은 같은 값이에요", async () => {
  tabs.fridge.onclick();
  assert.equal($("#today-request").value, "국물");
  $("#today-request").oninput({ target: { value: "매콤하게" } });
  openConditions.onclick();
  assert.equal(form.elements.notes.value, "매콤하게");
  assert.equal((await lastSaved()).notes, "매콤하게");
});

test("마이의 내 식사 조건은 저장을 눌러야 바뀌고, 알레르기를 어떻게 읽었는지 보여줘요", async () => {
  tabs.my.onclick();
  myForm.hidden = true; // 처음에는 접혀 있어요.
  $("#edit-own-conditions").onclick();
  assert.equal(myForm.hidden, false);
  assert.equal(myForm.elements.allergies.value, "땅콩, 새우");
  const before = saved.length;
  type(myForm, "allergies", "새우랑 키위");
  assert.match($("#my-allergy-hint").textContent, /검사하는 단어: 새우, 키위/);
  assert.equal($("#my-allergy-hint").hidden, false);
  await sleep(300);
  assert.equal(saved.length, before);
  myForm.elements.dislikes.value = "고수";
  await submit(myForm);
  const conditions = await lastSaved();
  assert.deepEqual([conditions.allergies, conditions.dislikes, conditions.notes], ["새우랑 키위", "고수", "매콤하게"]);
  assert.equal(myForm.hidden, true);
  assert.match($("#my-allergies-summary").textContent, /새우랑 키위/);
  type(myForm, "allergies", "");
  assert.equal($("#my-allergy-hint").hidden, true);
});

const find = (node, match) => {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
};
const textOf = (node) => (typeof node === "string" ? node : [node.textContent, ...(node.children ?? []).map(textOf)].join(" "));
const button = (root, label) => find(root, (node) => node.textContent === label && node.onclick);
const table = () => $("#fridge-table");
const addIngredient = (name) => {
  $("#add-name").value = name;
  submit($("#add-form"));
};
/** 첫 재료의 수정 칸을 열고 값을 바꿔 적용해요. */
const editFirst = (values) => {
  button(table(), "수정").onclick();
  const row = find(table(), (node) => node.className === "edit-row");
  for (const [name, value] of Object.entries(values)) find(row, (node) => node.name === name).value = value;
  submit(find(row, (node) => node.onsubmit));
};
/** 재료 하나만 두고 '확인 완료'까지 해요. */
const reviewedList = async (name) => {
  tabs.fridge.onclick();
  if (!$("#clear-ingredients").hidden) {
    $("#clear-ingredients").onclick();
    button(table(), "삭제하기").onclick();
  }
  addIngredient(name);
  $("#confirm-ingredients").onclick();
  assert.equal((await lastState()).reviewed, true);
};
const makePlan = async () => {
  confirms.length = 0;
  planRequests.length = 0;
  await submit(form);
};

test("재료는 표로 보여주고, 행의 수정 칸에서 적용을 눌러야 바뀌어요", async () => {
  await reviewedList("계란");
  const head = find(table(), (node) => node.className === "ingredients");
  assert.ok(head);
  assert.match(textOf(table()), /계란/);
  button(table(), "수정").onclick();
  const row = find(table(), (node) => node.className === "edit-row");
  find(row, (node) => node.name === "name").value = "메추리알";
  button(row, "취소").onclick();
  assert.equal((await lastState()).ingredients[0].name, "계란");
  assert.equal(find(table(), (node) => node.className === "edit-row"), null);
});

test("확인한 목록은 유통기한만 고치면 다시 확인하지 않고, 새 날짜를 식단에 보내요", async () => {
  await reviewedList("계란");
  for (const expiry of ["2000-01-01", "", "2999-01-01"]) {
    editFirst({ expiry });
    const state = await lastState();
    assert.deepEqual([state.reviewed, state.ingredients[0].expiry, state.ingredients[0].estimated], [true, expiry, undefined]);
  }
  await makePlan();
  assert.equal(planRequests[0].ingredients[0].expiry, "2999-01-01");
});

test("'예상 기한 넣기'도 유통기한만 바꾸므로 확인한 상태를 지켜요", async () => {
  await reviewedList("두부");
  editFirst({ expiry: "" });
  button(table(), "수정").onclick();
  button(table(), "예상 기한 넣기 (오늘 산 경우)").onclick();
  const state = await lastState();
  assert.deepEqual([state.reviewed, state.ingredients[0].estimated], [true, true]);
});

test("이름·수량을 고치거나 재료를 더하고 지우면 다시 확인해요", async () => {
  const edits = {
    이름: () => editFirst({ name: "메추리알" }),
    수량: () => editFirst({ quantity: "2개" }),
    추가: () => addIngredient("우유"),
    삭제: () => {
      button(table(), "수정").onclick();
      button(table(), "이 재료 삭제").onclick();
      button(table(), "삭제하기").onclick();
    },
  };
  for (const [label, edit] of Object.entries(edits)) {
    await reviewedList("계란");
    edit();
    assert.equal((await lastState()).reviewed, false, label);
  }
});

test("선택 삭제는 고른 재료만 묻고 지워요", async () => {
  await reviewedList("계란");
  addIngredient("우유, 김치");
  const box = find(table(), (node) => node.ariaLabel === "우유 선택");
  box.onchange({ target: { checked: true } });
  assert.match(textOf(table()), /1개 선택/);
  button(table(), "선택한 1개 삭제").onclick();
  assert.match(textOf(table()), /선택한 재료 1개를 지울까요/);
  button(table(), "삭제하기").onclick();
  assert.deepEqual((await lastState()).ingredients.map((item) => item.name).sort(), ["계란", "김치"]);
});

test("확인하지 않은 목록은 유통기한을 고쳐도 확인한 것으로 바뀌지 않아요", async () => {
  await reviewedList("계란");
  addIngredient("우유");
  editFirst({ expiry: "2999-01-01" });
  assert.equal((await lastState()).reviewed, false);
});

test("앞으로의 식단이 없거나 지난 식단만 있으면 묻지 않고 만들어요", async () => {
  await reviewedList("계란");
  nextPlanDate = "2000-01-01";
  await makePlan(); // 앞 테스트에서 만든 식단을 지난 식단으로 바꿔요.
  nextPlanDate = localDay();
  await makePlan();
  assert.deepEqual([confirms.length, planRequests.length], [0, 1]);
  assert.equal(planRequests[0].conditions.servings, 1);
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

test("식단은 달력과 선택한 날의 메뉴를 보여주고, 월간·주간·일간을 바꿀 수 있어요", async () => {
  tabs.plan.onclick();
  assert.match(textOf($("#plan")), /계란찜/);
  for (const mode of ["월간", "일간", "주간"]) {
    button($("#plan"), mode).onclick();
    assert.match(textOf($("#plan")), /계란찜/, mode);
  }
  assert.ok(find($("#plan"), (node) => node.dataset?.day === localDay()));
});

test("'다른 메뉴'는 그 끼니만 바꾸고, 실패하면 그대로 둬요", async () => {
  await reviewedList("계란");
  nextPlanDate = localDay();
  answer = true;
  await makePlan();
  button($("#plan"), "메뉴 보기").onclick();

  swapReply = { status: 502, json: async () => ({ error: "같은 메뉴가 다시 나왔어요." }) };
  await button($("#meal"), "다른 메뉴").onclick();
  assert.match($("#message").textContent, /같은 메뉴.*그대로/);
  assert.match(textOf($("#meal")), /계란찜/);
  const [sent] = swapRequests;
  assert.deepEqual([sent.date, sent.slot, sent.current, sent.conditions.days, sent.conditions.mealsPerDay],
    [localDay(), "저녁", "계란찜", 1, 1]);

  const next = planOn(localDay());
  Object.assign(next.days[0].meals[0], { name: "파전", missingIngredients: ["대파"] });
  swapReply = { status: 200, json: async () => ({ plan: next }) };
  await button($("#meal"), "다른 메뉴").onclick();
  assert.match(textOf($("#meal")), /파전/);
  assert.match($("#message").textContent, /'계란찜' 대신 '파전'/);
});

test("장보기는 한 조건으로 아직 조회하지 않은 재료만 조회하고, 조건을 바꾸면 남은 조회를 멈춰요", async (t) => {
  await reviewedList("계란");
  const plan = planOn(localDay());
  plan.days[0].meals[0].missingIngredients = ["두부", "애호박"];
  const originalFetch = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, "fetch", (path, options) => {
    if (path === "/api/plan") return Promise.resolve({ status: 200, json: async () => plan });
    if (path !== "/api/shopping/product") return originalFetch(path, options);
    return new Promise((resolve) => requests.push({ options, resolve }));
  });
  answer = true;
  await makePlan();
  tabs.shopping.onclick();
  const reply = (name) => ({ status: 200, json: async () => ({
    configured: true, product: { name, price: 3200, inStock: true, url: "https://example.com/item" },
  }) });

  assert.equal($("#lookup-all").textContent, "상품 찾기 · 2건");
  const first = $("#lookup-all").onclick();
  await sleep(0);
  const [{ options, resolve }] = requests;
  assert.equal(options.method, "POST");
  assert.equal(options.headers["X-Fridge-Account"], status.accountId);
  assert.deepEqual(JSON.parse(options.body), { name: "두부", preference: "price" });
  resolve(reply("국산 두부"));
  await sleep(10);
  assert.equal(requests.length, 2);
  assert.match(textOf($("#shopping-list")), /국산 두부.*3,200원.*재고 있음/);

  // 조건을 바꾸면 남은 조회는 멈추고, 늦게 온 응답은 쓰지 않아요.
  $("#shopping-condition").onchange({ target: { value: "organic" } });
  assert.equal(requests[1].options.signal.aborted, true);
  requests[1].resolve(reply("늦게 온 애호박"));
  await first;
  assert.doesNotMatch(textOf($("#shopping-list")), /늦게 온 애호박|국산 두부/);
  assert.equal($("#lookup-all").textContent, "상품 찾기 · 2건");

  // 다시 가격 조건으로 돌아오면 이미 조회한 두부는 다시 조회하지 않아요.
  $("#shopping-condition").onchange({ target: { value: "price" } });
  assert.equal($("#lookup-all").textContent, "상품 찾기 · 1건");
  const again = $("#lookup-all").onclick();
  await sleep(0);
  assert.equal(requests.length, 3);
  assert.deepEqual(JSON.parse(requests[2].options.body), { name: "애호박", preference: "price" });
  requests[2].resolve(reply("애호박 1개"));
  await again;
  assert.match(textOf($("#shopping-list")), /국산 두부.*애호박 1개/s);
  assert.equal($("#lookup-all").disabled, true);
});

test("함께할 멤버가 없으면 채팅 대신 초대 안내를 보여줘요", () => {
  tabs.chat.onclick();
  assert.match(textOf($("#chat")), /함께 채팅할 멤버가 없어요/);
});
