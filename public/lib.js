// 화면과 무관한 순수 함수들 (Node 테스트에서도 불러와요)

export const STORAGE_KEY = "fridge-app:v1";

export const DEFAULT_CONDITIONS = Object.freeze({
  allergies: "",
  dislikes: "",
  notes: "",
  maxMinutes: null,
  days: 3,
  mealsPerDay: 2,
});

/** 기기의 현지 시간 기준 YYYY-MM-DD (toISOString 은 UTC 라서 쓰지 않아요) */
export function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDay(day, today) {
  const [year, month, date] = day.split("-").map(Number);
  const weekday = "일월화수목금토"[new Date(year, month - 1, date).getDay()];
  const label = `${month}월 ${date}일 (${weekday})`;
  return day === today ? `${label} · 오늘` : label;
}

let counter = 0;
// crypto.randomUUID 는 http LAN 접속에서는 쓸 수 없어요.
export const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function makeIngredient({ name = "", quantity = "", expiry = "", confidence = "high" } = {}) {
  return { id: newId(), name: String(name), quantity: String(quantity), expiry: String(expiry), confidence };
}

/** 기존 목록(사용자 수정분)은 유지하고 새 이름만 더해요. */
export function mergeIngredients(existing, found) {
  const key = (name) => name.replace(/\s+/g, "").toLowerCase();
  const seen = new Set(existing.map((i) => key(i.name)));
  const merged = [...existing];
  for (const item of found) {
    if (!item.name || seen.has(key(item.name))) continue;
    seen.add(key(item.name));
    merged.push(makeIngredient(item));
  }
  return merged;
}

function isPlan(plan) {
  return (
    Array.isArray(plan?.days) &&
    plan.days.every(
      (day) =>
        typeof day?.date === "string" &&
        Array.isArray(day.meals) &&
        day.meals.every((m) => [m?.usedIngredients, m?.missingIngredients, m?.steps, m?.warnings].every(Array.isArray)),
    )
  );
}

/** 저장된 값이 깨졌거나 예전 형식이어도 앱이 뜨도록 걸러요. */
export function parseState(raw) {
  let saved = {};
  try {
    saved = JSON.parse(raw) ?? {};
  } catch {
    // 처음부터 시작
  }
  const ingredients = Array.isArray(saved.ingredients)
    ? saved.ingredients.filter((i) => typeof i?.name === "string").map(makeIngredient)
    : [];
  return {
    ingredients,
    conditions: { ...DEFAULT_CONDITIONS, ...(typeof saved.conditions === "object" ? saved.conditions : {}) },
    reviewed: saved.reviewed === true,
    plan: isPlan(saved.plan) ? saved.plan : null,
  };
}
