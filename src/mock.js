// API 키 없이 화면 흐름을 확인하기 위한 가짜 클라이언트.
// 실제 SDK 의 client.beta.messages.stream(...).finalMessage() 모양만 흉내 내요.

import { findViolations } from "../public/allergy.js";

const reply = (value) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify(value) }],
});

function mockIngredients() {
  return {
    ingredients: [
      { name: "계란", quantity: "6개", confidence: "high" },
      { name: "두부", quantity: "1모", confidence: "high" },
      { name: "대파", quantity: "1대", confidence: "high" },
      { name: "애호박", quantity: "반 개", confidence: "low" },
      { name: "김치", quantity: "1통", confidence: "high" },
    ],
  };
}

// [요리 이름, 재료(첫 번째가 주재료), 조리 단계]. 모의 모드에서도 실제로 있는 요리만 보여줘요.
const DISHES = [
  ["두부조림", ["두부", "대파", "간장"], ["두부를 도톰하게 썰어 노릇하게 부쳐요.", "간장 양념과 대파를 올려요.", "약불에서 졸여요."]],
  ["계란말이", ["계란", "대파"], ["계란을 풀고 다진 대파를 섞어요.", "팬에 조금씩 부으며 말아요.", "한 김 식혀 썰어요."]],
  ["김치볶음밥", ["김치", "밥", "대파"], ["대파와 김치를 볶아요.", "밥을 넣고 고루 볶아요.", "소금으로 간해요."]],
  ["애호박볶음", ["애호박", "양파"], ["애호박과 양파를 썰어요.", "팬에 식용유를 두르고 볶아요.", "소금으로 간해요."]],
  ["감자채볶음", ["감자", "양파"], ["감자를 채 썰어 물에 헹궈요.", "양파와 함께 볶아요.", "소금과 후추로 간해요."]],
  ["콩나물국", ["콩나물", "대파"], ["물에 콩나물을 넣고 끓여요.", "대파를 넣어요.", "소금으로 간해요."]],
  ["제육볶음", ["돼지고기", "양파", "고추장"], ["돼지고기를 고추장 양념에 재워요.", "양파와 함께 볶아요.", "속까지 익혀요."]],
  ["된장찌개", ["된장", "두부", "애호박"], ["물에 된장을 풀어 끓여요.", "애호박을 넣어요.", "두부를 넣고 한소끔 더 끓여요."]],
  ["시금치나물", ["시금치", "참기름"], ["시금치를 데쳐요.", "물기를 짜요.", "소금과 참기름으로 무쳐요."]],
  ["흰쌀밥", ["쌀"], ["쌀을 씻어 불려요.", "물을 맞춰 밥을 지어요.", "뜸을 들여요."]],
];

// 모의 응답의 1인분 양
const MOCK_AMOUNTS = {
  두부: { quantity: 0.5, unit: "모" }, 계란: { quantity: 2, unit: "개" }, 대파: { quantity: 0.25, unit: "대" },
  김치: { quantity: 100, unit: "g" }, 밥: { quantity: 1, unit: "공기" }, 간장: { quantity: 1, unit: "큰술" },
  돼지고기: { quantity: 150, unit: "g" }, 된장: { quantity: 1, unit: "큰술" }, 쌀: { quantity: 90, unit: "g" },
};

/** 알레르기·싫어하는 음식이 없는 요리만, 보유 재료를 쓰는 것부터 */
function mockDishes(data) {
  const owned = data.ingredients.filter((i) => !i.allergens).map((i) => i.name);
  const dislikes = String(data.dislikes ?? "").split(/[,，、\n]+/).map((word) => word.trim()).filter(Boolean);
  const dishes = DISHES.map(([name, ingredients, steps]) => ({
    name: `(예시) ${name}`,
    usedIngredients: ingredients.filter((i) => owned.includes(i)),
    missingIngredients: ingredients.filter((i) => !owned.includes(i)),
    steps,
  })).filter((dish) =>
    !findViolations([{ meals: [dish] }], data.allergies).length &&
    !dislikes.some((word) => JSON.stringify(dish).includes(word)));
  const fitting = dishes.filter((dish) => dish.usedIngredients.length);
  return fitting.length ? fitting : dishes;
}

function mockPlan(data) {
  const dishes = mockDishes(data);
  let index = 0;
  return {
    days: data.dates.map((date) => ({
      date,
      // 고를 요리가 없으면 끼니가 비어서 "식단을 만들지 못했어요" 오류가 돼요.
      meals: (dishes.length ? data.mealSlots : []).map(() => {
        const dish = dishes[index % dishes.length];
        index++;
        const [carbsG, proteinG, fatG] = [40 + (index % 3) * 10, 15 + (index % 4) * 4, 10 + (index % 2) * 6];
        return {
          ...dish,
          cookMinutes: Math.min(15, data.maxCookMinutes ?? 15),
          kcal: 4 * (carbsG + proteinG) + 9 * fatG,
          carbsG, proteinG, fatG,
          amounts: [...dish.usedIngredients, ...dish.missingIngredients].map((name) => ({
            name, ...(MOCK_AMOUNTS[name] ?? { quantity: 1, unit: "개" }),
          })),
        };
      }),
    })),
    notes: "모의 모드의 예시 식단이에요. 실제 AI 결과가 아니에요.",
  };
}

export function createMockClient({ delayMs = 300 } = {}) {
  return {
    beta: {
      messages: {
        stream(params) {
          return {
            async finalMessage() {
              await new Promise((resolve) => setTimeout(resolve, delayMs));
              const { content } = params.messages[0];
              if (content.some((block) => block.type === "image")) return reply(mockIngredients());
              const plan = mockPlan(JSON.parse(content[0].text));
              // "다른 메뉴" 요청이면 피할 이름과 겹치지 않게 해요.
              const avoid = JSON.parse(content[1]?.text.match(/\[.*\]$/)?.[0] ?? "[]");
              for (const meal of plan.days.flatMap((day) => day.meals)) {
                while (avoid.includes(meal.name)) meal.name += " (새로)";
              }
              return reply(plan);
            },
          };
        },
      },
    },
  };
}
