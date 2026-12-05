import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { todayConditions } from "../public/lib.js";
import { createPlan } from "../src/claude.js";
import { createMockClient } from "../src/mock.js";

const TODAY = "2026-12-04";
const items = (...names) => names.map((name) => ({ name, quantity: "", expiry: "" }));
const input = (ingredients, conditions = {}) => ({
  startDate: TODAY,
  ingredients,
  conditions: { allergies: "", dislikes: "", notes: "", maxMinutes: null, days: 3, mealsPerDay: 4, ...conditions },
});

/** 모델에게 보내는 지시문 */
async function systemPrompt(conditions) {
  let system;
  const client = { beta: { messages: { stream: (params) => {
    system = params.system;
    const meals = [{ name: "두부조림", usedIngredients: ["두부"], missingIngredients: ["간장"], steps: ["졸여요."], cookMinutes: 10, kcal: 300 }];
    return { finalMessage: async () => ({
      stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ days: [{ date: TODAY, meals }], notes: "" }) }],
    }) };
  } } } };
  await createPlan(client, input(items("두부"), conditions));
  return system;
}

describe("real dishes", () => {
  test("both menu plan and today's meal ask for real dishes, not forced mixes", async () => {
    for (const conditions of [{ days: 1, mealsPerDay: 1 }, todayConditions({ allergies: "", dislikes: "", notes: "" })]) {
      const system = await systemPrompt(conditions);
      assert.match(system, /실제로 있는 요리/);
      assert.match(system, /검색하면 레시피/);
      assert.match(system, /다 쓰지 않아도 됩니다/);
      assert.match(system, /missingIngredients 에 적/);
      assert.doesNotMatch(system, /최대한 쓰고/);
      // 기존 안전 규칙은 그대로예요.
      assert.match(system, /allergies 의 식품과 그 성분/);
      assert.match(system, /dislikes 의 음식은 사용하지 않습니다/);
      assert.match(system, /유통기한이 지난 날짜의 끼니에는 그 재료를 쓰지 않습니다/);
      assert.match(system, /위의 규칙이 항상 먼저/);
    }
  });
});

describe("mock menus", () => {
  const plan = (ingredients, conditions) => createPlan(createMockClient({ delayMs: 0 }), input(ingredients, conditions));
  const meals = (result) => result.days.flatMap((day) => day.meals);

  test("names are known dishes, never an ingredient with a verb stuck on", async () => {
    const result = await plan(items("우유", "김치", "두부", "계란"));
    for (const meal of meals(result)) {
      assert.match(meal.name, /^\(예시\) /);
      assert.doesNotMatch(meal.name, /(우유|두부|계란) 볶음/);
    }
    assert.ok(meals(result).some((m) => m.name === "(예시) 두부조림" && m.usedIngredients.includes("두부")));
  });

  test("buys what the dish needs when nothing in the fridge fits", async () => {
    const result = await plan(items("젤리"));
    for (const meal of meals(result)) {
      assert.deepEqual(meal.usedIngredients, []);
      assert.ok(meal.missingIngredients.length > 0);
    }
  });

  test("leaves out allergens and disliked food", async () => {
    for (const allergies of ["계란", "대두", "밀", "우유", "생선", "돼지고기", "계란, 대두, 밀, 돼지고기"]) {
      // 서버 검사에 걸리면 createPlan 이 오류를 내요.
      await plan(items("계란", "두부", "김치"), { allergies });
    }
    const result = await plan(items("계란", "두부", "김치"), { dislikes: "김치, 양파" });
    assert.doesNotMatch(JSON.stringify(result.days), /김치|양파/);
  });
});
