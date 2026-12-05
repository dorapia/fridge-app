// public/app.js 를 가짜 화면에서 실행해, 같은 저장값을 쓰는 입력칸들이 서로를 덮어쓰지 않는지 봐요.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

function fakeElement(name = "") {
  const fields = new Map();
  const element = {
    name, value: "", textContent: "", className: "", hidden: false, dataset: {}, options: [],
    append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {}, scrollIntoView() {},
  };
  element.elements = new Proxy({}, {
    get: (_, key) => fields.get(key) ?? fields.set(key, fakeElement(key)).get(key),
  });
  return element;
}

const nodes = new Map();
const $ = (selector) => nodes.get(selector) ?? nodes.set(selector, fakeElement()).get(selector);
const tabs = Object.fromEntries(["fridge", "plan", "my"].map((tab) => [tab, Object.assign(fakeElement(), { dataset: { tab } })]));
const openConditions = Object.assign(fakeElement(), { dataset: { go: "conditions" } });

const saved = [];
const stored = { ingredients: [], conditions: { allergies: "땅콩, 새우", dislikes: "", notes: "" }, reviewed: false, plan: null };
const status = { authRequired: true, authenticated: true, status: "approved", accountId: "me" };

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
  fetch: async (path, options = {}) => {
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
