import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  amountFor, findDislikes, applyCooking, joinLists, macroRatios, mealAt, moveMeal, orderShopping, parseAmount, plannedKcal,
  remainingAmount, scaledAmount, setMeal,
} from "../public/lib.js";

const TODAY = "2026-12-05";
const dish = (slot, name, extra = {}) => ({
  slot, name, usedIngredients: ["두부"], missingIngredients: [], steps: ["끓여요."], warnings: [], ...extra,
});
const plan = () => ({
  days: [
    { date: "2026-12-04", meals: [dish("저녁", "어제 저녁")] },
    { date: TODAY, meals: [dish("점심", "오늘 점심"), dish("저녁", "오늘 저녁", { servings: 2 })] },
    { date: "2026-12-07", meals: [dish("저녁", "모레 저녁")] },
  ],
  conditions: { allergies: "땅콩" }, history: [{ days: [] }], suggestion: { id: "s" },
});
const slots = (value) => value.days.map((day) => [day.date, day.meals.map((meal) => `${meal.slot} ${meal.name}`)]);

describe("moving a meal to another date", () => {
  test("keeps the slot, creates the day, drops the emptied day and keeps the rest", () => {
    const before = plan();
    const moved = moveMeal(before, { fromDate: "2026-12-07", slot: "저녁", toDate: "2026-12-06", today: TODAY });
    assert.deepEqual(before, plan());
    assert.deepEqual(slots(moved), [
      ["2026-12-04", ["저녁 어제 저녁"]],
      [TODAY, ["점심 오늘 점심", "저녁 오늘 저녁"]],
      ["2026-12-06", ["저녁 모레 저녁"]],
    ]);
    assert.deepEqual([moved.conditions, moved.history, moved.suggestion], [{ allergies: "땅콩" }, [{ days: [] }], { id: "s" }]);
  });

  test("keeps servings and recalculates only the expiry warnings for the new date", () => {
    const start = setMeal(plan(), TODAY, "저녁", dish("저녁", "오늘 저녁", { servings: 2, warnings: ["설정한 최대 조리 시간(10분)을 넘어요."] }));
    const moved = moveMeal(start, {
      fromDate: TODAY, slot: "저녁", toDate: "2026-12-09", today: TODAY, ingredients: [{ name: "두부", expiry: "2026-12-06" }],
    });
    const meal = mealAt(moved, "2026-12-09", "저녁");
    assert.equal(meal.servings, 2);
    assert.deepEqual(meal.warnings, ["설정한 최대 조리 시간(10분)을 넘어요.", "'두부'은(는) 이 날짜에는 유통기한이 지나요."]);
    assert.equal(mealAt(moved, TODAY, "저녁"), undefined);
  });

  test("refuses an occupied target, past dates and missing meals", () => {
    assert.throws(() => moveMeal(plan(), { fromDate: "2026-12-07", slot: "저녁", toDate: TODAY, today: TODAY }), /12월 5일 저녁에 이미 메뉴/);
    assert.throws(() => moveMeal(plan(), { fromDate: "2026-12-04", slot: "저녁", toDate: "2026-12-08", today: TODAY }), /오늘 이후/);
    assert.throws(() => moveMeal(plan(), { fromDate: TODAY, slot: "점심", toDate: "2026-12-01", today: TODAY }), /오늘 이후/);
    assert.throws(() => moveMeal(plan(), { fromDate: TODAY, slot: "아침", toDate: "2026-12-08", today: TODAY }), /옮길 메뉴/);
    assert.throws(() => moveMeal(plan(), { fromDate: TODAY, slot: "점심", toDate: "2026-02-30", today: TODAY }), /날짜/);
  });
});

test("moving to the same date returns the plan unchanged", () => {
  const value = plan();
  assert.equal(moveMeal(value, { fromDate: TODAY, slot: "점심", toDate: TODAY, today: TODAY }), value);
});

test("setting a meal replaces that slot only, in slot order, and narrows plan-wide allergies", () => {
  const result = setMeal(plan(), TODAY, "아침", dish("", "아침밥", { allergies: "" }));
  assert.deepEqual(slots(result)[1], [TODAY, ["아침 아침밥", "점심 오늘 점심", "저녁 오늘 저녁"]]);
  assert.equal(result.conditions.allergies, "");
  const fresh = setMeal(null, TODAY, "저녁", dish("", "첫 끼"));
  assert.deepEqual(slots(fresh), [[TODAY, ["저녁 첫 끼"]]]);
});

describe("ingredient amounts", () => {
  test("reads common Korean amounts", () => {
    assert.deepEqual(parseAmount("1모"), { value: 1, unit: "모" });
    assert.deepEqual(parseAmount("반 모"), { value: 0.5, unit: "모" });
    assert.deepEqual(parseAmount("1/2모"), { value: 0.5, unit: "모" });
    assert.deepEqual(parseAmount("10 개"), { value: 10, unit: "개" });
    for (const text of ["", "조금", "한 팩", "0개", "1팩 반"]) assert.equal(parseAmount(text), null);
  });

  test("scales the per-person amount", () => {
    assert.equal(scaledAmount({ quantity: 0.5, unit: "모" }, 3), "1.5모");
    assert.equal(scaledAmount({ quantity: 0.25, unit: "대" }, 1), "0.25대");
    assert.equal(scaledAmount(null, 2), "");
  });

  test("prefills what is left only when the units match, otherwise leaves it blank", () => {
    assert.equal(remainingAmount("10개", { quantity: 2, unit: "개" }, 1), "8개");
    assert.equal(remainingAmount("1모", { quantity: 0.5, unit: "모" }, 1), "0.5모");
    assert.equal(remainingAmount("1kg", { quantity: 300, unit: "g" }, 2), "0.4kg");
    assert.equal(remainingAmount("1모", { quantity: 0.5, unit: "모" }, 2), "", "다 쓰면 빈칸");
    assert.equal(remainingAmount("1팩", { quantity: 1, unit: "개" }, 1), "");
    assert.equal(remainingAmount("", { quantity: 1, unit: "개" }, 1), "");
    assert.equal(remainingAmount("3개", null, 1), "");
  });

  test("finds the amount by ingredient name", () => {
    const meal = { amounts: [{ name: "계란", quantity: 2, unit: "개" }] };
    assert.deepEqual(amountFor(meal, "계란 2개"), meal.amounts[0]);
    assert.equal(amountFor(meal, "두부"), null);
    assert.equal(amountFor({}, "계란"), null);
  });

  test("cooking updates filled quantities, keeps blanks and removes used items", () => {
    const fridge = [
      { id: "a", name: "두부", quantity: "1모" }, { id: "b", name: "계란", quantity: "10개" }, { id: "c", name: "대파", quantity: "1대" },
    ];
    const result = applyCooking(fridge, { remaining: { a: "반 모", b: " ", c: "1대" }, used: ["b"] });
    assert.deepEqual(result.ingredients.map((item) => [item.id, item.quantity]), [["a", "반 모"], ["c", "1대"]]);
    assert.deepEqual([result.updated, result.removed], [1, 1]);
    assert.equal(fridge[0].quantity, "1모");
  });
});

test("macro ratios add up to 100 and need all three values", () => {
  assert.deepEqual(macroRatios({ carbs: 68, protein: 15, fat: 19 }), { grams: [68, 15, 19], percent: [54, 12, 34] });
  assert.equal(macroRatios({ carbs: 10, protein: 5 }), null);
  assert.equal(macroRatios({ carbs: 0, protein: 0, fat: 0 }), null);
  for (const value of [[1, 1, 1], [9, 23, 17], [43, 19, 17]]) {
    const { percent } = macroRatios({ carbs: value[0], protein: value[1], fat: value[2] });
    assert.equal(percent.reduce((a, b) => a + b, 0), 100);
  }
});

test("daily calories add only meals with a value and say how many", () => {
  assert.deepEqual(plannedKcal([{ kcal: 500 }, { kcal: null }, { kcal: 300 }]), { total: 800, known: 2, all: 3 });
  assert.equal(plannedKcal([{}, { kcal: 0 }]), null);
});

test("member lists merge without duplicates", () => {
  assert.equal(joinLists("땅콩, 새우", "", "새우,우유", undefined), "땅콩, 새우, 우유");
});

test("bought items move down and come back to their place", () => {
  const items = [{ name: "a" }, { name: "b" }, { name: "c" }];
  assert.deepEqual(orderShopping(items, ["a"]).map((item) => item.name), ["b", "c", "a"]);
  assert.deepEqual(orderShopping(items, []).map((item) => item.name), ["a", "b", "c"]);
});

test("dislikes are found in the menu name or its ingredients", () => {
  const meal = { name: "고수 무침", usedIngredients: ["오이"], missingIngredients: ["가지 1개"] };
  assert.deepEqual(findDislikes(meal, "가지, 고수, 당근"), ["가지", "고수"]);
  assert.deepEqual(findDislikes(meal, ""), []);
});
