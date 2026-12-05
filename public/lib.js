// 화면과 무관한 순수 함수들 (Node 테스트에서도 불러와요)

export const STORAGE_KEY = "fridge-app:v1";

// 사진 1장의 base64 최대 길이. 5장을 보내도 Vercel 요청 한도(4.5MB)를 넘지 않아요.
export const MAX_IMAGE_BASE64 = 800_000;
// [긴 변 픽셀, JPEG 품질] 용량이 넘으면 다음 단계로 줄여요.
export const SHRINK_STEPS = [[1568, 0.85], [1568, 0.7], [1280, 0.7], [1024, 0.65], [800, 0.6]];

/** 한도에 맞을 때까지 단계적으로 다시 인코딩해요. 끝까지 넘으면 null. */
export async function encodeWithinLimit(encode, limit = MAX_IMAGE_BASE64) {
  for (const [side, quality] of SHRINK_STEPS) {
    const result = await encode(side, quality);
    if (result.data.length <= limit) return result;
  }
  return null;
}

/** 서버 응답에서 보여줄 오류 문구를 고르고, 성공이면 null. */
export function responseError(status, data) {
  // 오래 걸린 요청은 200 으로 시작한 뒤 { error } 가 올 수 있어요.
  if (status >= 200 && status < 300 && data && !data.error) return null;
  if (typeof data?.error === "string") return data.error;
  // Vercel 이 직접 보내는 오류는 JSON 이 아니에요.
  if (status === 413) return "사진 용량이 서버 한도(약 4MB)를 넘었어요. 사진 수를 줄여 주세요.";
  if (status === 504) return "서버 처리 시간이 초과됐어요. 일수나 끼니 수를 줄여 다시 시도해 주세요.";
  return "서버 응답을 읽지 못했어요. 잠시 후 다시 시도해 주세요.";
}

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
