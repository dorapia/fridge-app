import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import {
  SAMPLE_PLAN, allergiesChanged, dayKcal, expiryStatus, findOwned, kcalText, mealIngredients, parseState,
  deletedMessage, searchTerm, shareText, shopLinks, shoppingList, sortByExpiry, todayConditions,
} from "../public/lib.js";
import { createPlan } from "../src/claude.js";
import { createMockClient } from "../src/mock.js";
import { validateDraft } from "../src/validate.js";

const TODAY = "2026-12-04";
const item = (name, expiry = "") => ({ name, quantity: "", expiry });
const meal = (extra = {}) => ({
  slot: "저녁", name: "두부조림", usedIngredients: ["두부"], missingIngredients: [], steps: ["졸여요."], warnings: [], ...extra,
});

describe("kcal", () => {
  const input = {
    startDate: TODAY,
    ingredients: [item("두부")],
    conditions: { allergies: "", dislikes: "", notes: "", maxMinutes: null, days: 1, mealsPerDay: 4 },
  };

  test("plan request asks for kcal and keeps only sane estimates, in one AI call", async () => {
    const calls = [];
    const values = [520, 0, "300", 99999];
    const client = {
      beta: { messages: { stream: (params) => {
        calls.push(params);
        const meals = values.map((kcal) => ({
          name: "두부조림", usedIngredients: ["두부"], missingIngredients: [], steps: ["졸여요."], cookMinutes: 10, kcal,
        }));
        return { finalMessage: async () => ({
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify({ days: [{ date: TODAY, meals }], notes: "" }) }],
        }) };
      } } },
    };
    const plan = await createPlan(client, input);
    assert.equal(calls.length, 1);
    const schema = calls[0].output_config.format.schema.properties.days.items.properties.meals.items;
    assert.ok(schema.required.includes("kcal"));
    assert.match(calls[0].system, /kcal/);
    assert.deepEqual(plan.days[0].meals.map((m) => m.kcal), [520, null, null, null]);
  });

  test("mock plan has kcal", async () => {
    const plan = await createPlan(createMockClient({ delayMs: 0 }), input);
    assert.ok(plan.days[0].meals.every((m) => m.kcal > 0));
  });

  test("labels and daily total skip old plans without values", () => {
    assert.equal(kcalText(1840), "약 1,840 kcal");
    for (const value of [undefined, null, "100", 0]) assert.equal(kcalText(value), "");
    assert.equal(dayKcal({ meals: [meal({ kcal: 500 }), meal({ kcal: 320 })] }), 820);
    assert.equal(dayKcal({ meals: [meal({ kcal: 500 }), meal()] }), null);
    assert.equal(dayKcal({ meals: [] }), null);
  });
});

describe("expiry", () => {
  test("expired, soon and later", () => {
    assert.deepEqual(expiryStatus("2026-12-02", TODAY), { level: "expired", days: -2, label: "지남 12.02" });
    assert.deepEqual(expiryStatus("2026-12-04", TODAY), { level: "soon", days: 0, label: "D-day · 12.04" });
    assert.deepEqual(expiryStatus("2026-12-07", TODAY), { level: "soon", days: 3, label: "D-3 · 12.07" });
    assert.deepEqual(expiryStatus("2027-01-01", TODAY), { level: "ok", days: 28, label: "D-28 · 01.01" });
    assert.equal(expiryStatus("", TODAY), null);
    assert.equal(expiryStatus("2026-13-40", TODAY), null);
  });

  test("sorts soonest first, undated last, without changing the list", () => {
    const list = [item("소금"), item("계란", "2026-12-18"), item("우유", "2026-12-02"), item("김치")];
    assert.deepEqual(sortByExpiry(list).map((i) => i.name), ["우유", "계란", "소금", "김치"]);
    assert.equal(list[0].name, "소금");
  });
});

describe("menu ingredients and shopping", () => {
  const fridge = [item("두부"), item("계란")];

  test("matches fridge names with or without amounts", () => {
    assert.equal(findOwned("두부 1모", fridge).name, "두부");
    assert.equal(findOwned("계 란", fridge).name, "계란");
    assert.equal(findOwned("두부면", fridge), undefined);
  });

  test("have/missing follows the current fridge, not the old plan", () => {
    const result = mealIngredients(meal({ usedIngredients: ["두부 1모", "대파"], missingIngredients: ["계란", "된장", "소금", "된장"] }), fridge);
    assert.deepEqual(result.have.map((i) => i.name), ["두부", "계란"]);
    assert.deepEqual(result.missing, ["대파", "된장"]);
  });

  test("shopping counts meals from today on and drops what is in the fridge", () => {
    const plan = { days: [
      { date: "2026-12-03", meals: [meal({ missingIngredients: ["우동면"] })] },
      { date: TODAY, meals: [meal({ missingIngredients: ["대파 1대", "된장"] }), meal({ missingIngredients: ["대파", "계란"] })] },
    ] };
    assert.deepEqual(shoppingList(plan, fridge, TODAY), [{ name: "대파", count: 2 }, { name: "된장", count: 1 }]);
    assert.deepEqual(shoppingList(null, fridge, TODAY), []);
    assert.equal(shareText([{ name: "대파", count: 2 }, { name: "된장", count: 1 }]), "냉털 장보기\n- 대파\n- 된장");
  });

  test("message after deleting says only what actually happened", () => {
    const dish = meal({ usedIngredients: ["두부", "소금"] });
    const said = (name, left, past = false) => deletedMessage(name, dish, left, past);
    assert.equal(said("두부", []), "'두부' 삭제: 냉장고 목록에서 지우고 장보기에 담았어요.");
    assert.equal(said("두부", [], true), "'두부' 삭제: 냉장고 목록에서 지웠어요.");
    assert.equal(said("소금", []), "'소금' 삭제: 냉장고 목록에서 지웠어요.");
    assert.equal(said("두부", [item("두부")]), "'두부' 삭제: 냉장고 목록에서 지웠어요. 같은 이름의 재료가 더 남아 있어요.");
  });

  test("search links carry only the ingredient name", () => {
    assert.equal(searchTerm("대파 1대"), "대파");
    assert.equal(searchTerm("계란2개"), "계란");
    assert.equal(searchTerm("우유(100ml)"), "우유");
    assert.equal(searchTerm("간장 약간"), "간장");
    assert.equal(searchTerm("7분도미"), "7분도미");
    const links = shopLinks("참치 & 마요 2개");
    const query = encodeURIComponent("참치 & 마요");
    assert.deepEqual(links.map((l) => l.url), [
      `https://www.kurly.com/search?sword=${query}`,
      `https://search.shopping.naver.com/search/all?query=${query}`,
    ]);
  });
});

describe("saved state", () => {
  test("today's one meal keeps saved allergies and dislikes only", () => {
    const saved = { allergies: "땅콩", dislikes: "고수", notes: "국물", maxMinutes: 20, days: 5, mealsPerDay: 3 };
    assert.deepEqual(todayConditions(saved),
      { allergies: "땅콩", dislikes: "고수", notes: "", maxMinutes: null, days: 1, mealsPerDay: 1 });
  });

  test("detects allergy changes after a plan was made", () => {
    const plan = { conditions: { allergies: "땅콩, 새우" } };
    assert.equal(allergiesChanged(plan, "새우,땅콩"), false);
    assert.equal(allergiesChanged(plan, "새우"), false);
    assert.equal(allergiesChanged(plan, "땅콩, 새우, 우유"), true);
    assert.equal(allergiesChanged({}, ""), false);
  });

  test("shopping checks round-trip and are cleaned", () => {
    assert.deepEqual(parseState('{"checked":["대파",3,null]}').checked, ["대파"]);
    assert.deepEqual(parseState(null).checked, []);
    const base = { ingredients: [], conditions: {} };
    assert.deepEqual(validateDraft({ ...base, checked: [" 대파 ", "대파", ""] }).checked, ["대파"]);
    assert.deepEqual(validateDraft(base).checked, []);
    for (const checked of ["대파", [1], ["가".repeat(61)], Array(201).fill("a")]) {
      assert.throws(() => validateDraft({ ...base, checked }), /장보기/);
    }
  });

  test("sample plan is a valid plan with estimates", () => {
    const state = parseState(JSON.stringify({ plan: SAMPLE_PLAN }));
    assert.ok(state.plan);
    assert.ok(SAMPLE_PLAN.days.every((day) => dayKcal(day) > 0));
  });
});

test("scripts never insert strings as HTML", async () => {
  const sources = await Promise.all(["../public/app.js", "../public/lib.js"].map((p) => readFile(new URL(p, import.meta.url), "utf8")));
  for (const source of sources) assert.doesNotMatch(source, /\.(inner|outer)HTML|insertAdjacentHTML|document\.write/);
});
