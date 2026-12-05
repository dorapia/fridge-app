// API 키 없이 화면 흐름을 확인하기 위한 가짜 클라이언트.
// 실제 SDK 의 client.beta.messages.stream(...).finalMessage() 모양만 흉내 내요.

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

function mockPlan(data) {
  const names = data.ingredients.filter((i) => !i.allergens).map((i) => i.name);
  let index = 0;
  return {
    days: data.dates.map((date) => ({
      date,
      meals: data.mealSlots.map(() => {
        const used = names.length ? [names[index % names.length]] : [];
        index++;
        return {
          name: `(예시) ${used[0] ?? "채소"} 볶음`,
          usedIngredients: used,
          missingIngredients: ["양파"],
          steps: ["재료를 먹기 좋게 썰어요.", "팬에 식용유를 두르고 볶아요.", "소금과 후추로 간해요."],
          cookMinutes: Math.min(15, data.maxCookMinutes ?? 15),
          kcal: 320 + ((index * 70) % 240),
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
