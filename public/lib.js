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

export function makeIngredient({ name = "", quantity = "", expiry = "", confidence = "high", estimated = false } = {}) {
  return {
    id: newId(), name: String(name), quantity: String(quantity), expiry: String(expiry), confidence,
    // 예상 표시는 날짜가 있을 때만 의미가 있어요.
    ...(estimated === true && expiry && { estimated: true }),
  };
}

const sameKey = (name) => name.replace(/\s+/g, "").toLowerCase();

/** 기존 목록(사용자 수정분)은 유지하고 새 이름만 더해요. */
export function mergeIngredients(existing, found) {
  const seen = new Set(existing.map((i) => sameKey(i.name)));
  const merged = [...existing];
  for (const item of found) {
    if (!item.name || seen.has(sameKey(item.name))) continue;
    seen.add(sameKey(item.name));
    merged.push(makeIngredient(item));
  }
  return merged;
}

/** "우유, 계란, 두부" 를 나눠요. 이미 있거나 겹치는 이름은 duplicates, 40자를 넘으면 tooLong. */
export function splitNames(text, existing = []) {
  const seen = new Set(existing.map((i) => sameKey(i.name)));
  const result = { names: [], duplicates: [], tooLong: [] };
  for (const name of String(text).split(/[,，、\n]+/).map((part) => part.trim()).filter(Boolean)) {
    if (name.length > 40) result.tooLong.push(name);
    else if (seen.has(sameKey(name))) result.duplicates.push(name);
    else {
      seen.add(sameKey(name));
      result.names.push(name);
    }
  }
  return result;
}

export const removeIngredients = (ingredients, ids) => ({
  left: ingredients.filter((item) => !ids.has(item.id)),
  used: ingredients.filter((item) => ids.has(item.id)),
});

// ---------- 예상 보관 기간 ----------

// 오늘 사서 보관한다고 보고, 출처에 나온 범위의 가장 짧은 날수만 써요. 출처에 없는 식품은 넣지 않아요.
// foodsafety.gov Cold Food Storage Chart (계란·고기·해산물), USDA FSIS Cooking for Groups (두부·유제품),
// Texas A&M AgriLife "Storing Vegetables" (채소. 양파·감자·고구마는 서늘한 실온 기준)
const STORAGE_DAYS = new Map(
  [
    [30, "버터"],
    [21, "계란 달걀"],
    [14, "양파 고구마"],
    [7, "두부 우유 요거트 요구르트 소시지 베이컨 대파 파 쪽파 마늘 당근 양배추 무 상추 셀러리 파슬리 감자"],
    [3, "돼지고기 삼겹살 목살 소고기 쇠고기 새우 조개 바지락 햄 애호박 오이 가지 파프리카 피망 고추 풋고추 청양고추 브로콜리 콜리플라워 아스파라거스"],
    [1, "닭고기 닭가슴살 닭다리 다짐육 다진돼지고기 다진소고기 다진쇠고기 생선 오징어 시금치 버섯 느타리버섯 새송이버섯 팽이버섯 표고버섯 양송이버섯 옥수수"],
  ].flatMap(([days, names]) => names.split(" ").map((name) => [name, days])),
);

/** 이름이 정확히 아는 식품일 때만 날수를, 모르면 null. ("냉동 새우", "두유" 는 모르는 식품) */
export const estimateDays = (name) => STORAGE_DAYS.get(String(name).replace(/\s+/g, "")) ?? null;

export function estimatedExpiry(name, today) {
  const days = estimateDays(name);
  return days === null ? "" : shiftDay(today, days);
}

/** 직접 넣은 기한이 항상 우선이에요. 비어 있고 아는 식품이면 예상 기한을 채워요. */
export function withExpiry(item, today) {
  const expiry = item.expiry ? "" : estimatedExpiry(item.name, today);
  return expiry ? { ...item, expiry, estimated: true } : item;
}

export const expiryWarning = ({ name, estimated }) =>
  `'${name}'은(는) 이 날짜에는 ${estimated ? "예상 보관 기간이" : "유통기한이"} 지나요.`;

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

const isSuggestion = (value) =>
  typeof value?.id === "string" && isPlan({ days: [{ date: value.date, meals: [value.meal] }] });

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
  // 계정에서는 추천이 plan 안에 함께 저장돼요. 식단이 없으면 days 가 비어 있어요.
  const suggestion = saved.suggestion ?? saved.plan?.suggestion;
  let plan = null;
  if (isPlan(saved.plan) && saved.plan.days.length) {
    const { suggestion: _, ...rest } = saved.plan;
    plan = rest;
  }
  return {
    ingredients,
    conditions: { ...DEFAULT_CONDITIONS, ...(typeof saved.conditions === "object" ? saved.conditions : {}) },
    reviewed: saved.reviewed === true,
    plan,
    suggestion: isSuggestion(suggestion) ? suggestion : null,
    checked: Array.isArray(saved.checked) ? saved.checked.filter((name) => typeof name === "string") : [],
  };
}

// ---------- 유통기한 ----------

const SOON_DAYS = 3;
const dayNumber = (day) => {
  const [year, month, date] = day.split("-").map(Number);
  const time = Date.UTC(year, month - 1, date);
  return new Date(time).toISOString().slice(0, 10) === day ? time / 86_400_000 : null;
};

/** 유통기한이 없거나 잘못됐으면 null. 당일까지는 먹을 수 있는 것으로 봐요. */
export function expiryStatus(expiry, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry ?? "") || dayNumber(expiry) === null) return null;
  const days = dayNumber(expiry) - dayNumber(today);
  const short = expiry.slice(5).replace("-", ".");
  if (days < 0) return { level: "expired", days, label: `지남 ${short}` };
  return { level: days <= SOON_DAYS ? "soon" : "ok", days, label: `${days === 0 ? "D-day" : `D-${days}`} · ${short}` };
}

/** 기한이 이른 순. 기한 없는 재료는 뒤에. 원래 목록은 바꾸지 않아요. */
export function sortByExpiry(ingredients) {
  const key = (item) => item.expiry || "9999-99-99";
  return [...ingredients].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

// ---------- 메뉴 재료와 장보기 ----------

// 집에 있다고 보는 기본 재료 (식단 프롬프트와 같게)
const BASICS = new Set(["물", "소금", "후추", "설탕", "식용유"]);
const AMOUNT_UNIT = "(?:개|모|대|g|kg|ml|L|컵|큰술|작은술|줌|통|봉|팩|장|쪽|알|마리|근)";

/** "대파 1대", "우유(100ml)" 에서 양을 뺀 재료 이름 */
export function searchTerm(name) {
  const trimmed = String(name).trim();
  const term = trimmed
    .replace(/\s*\([^)]*\)/g, "")
    .replace(new RegExp(`\\s*\\d+(?:[./]\\d+)?\\s*${AMOUNT_UNIT}$`, "i"), "")
    .replace(/\s+(?:약\s*)?\d.*$/, "")
    .replace(new RegExp(`\\s+(?:약간|조금|적당량|(?:반|한|두|세)\\s*${AMOUNT_UNIT})$`), "")
    .trim();
  return term || trimmed;
}

const nameKey = (name) => searchTerm(name).replace(/\s+/g, "").toLowerCase();

export function findOwned(name, ingredients) {
  const key = nameKey(name);
  return ingredients.find((item) => item.name.trim() && nameKey(item.name) === key);
}

/** 메뉴에 필요한 재료를 지금 냉장고 목록 기준으로 있음/없음으로 나눠요. */
export function mealIngredients(meal, ingredients) {
  const have = [];
  const missing = [];
  const seen = new Set();
  for (const name of [...meal.usedIngredients, ...meal.missingIngredients]) {
    const key = nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const owned = findOwned(name, ingredients);
    if (owned) have.push(owned);
    else if (!BASICS.has(searchTerm(name))) missing.push(searchTerm(name));
  }
  return { have, missing };
}

/** 메뉴 화면에서 재료를 삭제한 뒤의 안내. left 는 삭제하고 남은 냉장고 목록. */
export function deletedMessage(name, meal, left, past = false) {
  const done = `'${name}' 삭제: 냉장고 목록에서 지`;
  if (findOwned(name, left)) return `${done}웠어요. 같은 이름의 재료가 더 남아 있어요.`;
  const shopping = !past && mealIngredients(meal, left).missing.some((missing) => nameKey(missing) === nameKey(name));
  return shopping ? `${done}우고 장보기에 담았어요.` : `${done}웠어요.`;
}

/** 오늘 이후 끼니에서 냉장고에 없는 재료. count 는 쓰이는 끼니 수. */
export function shoppingList(plan, ingredients, today) {
  const items = new Map();
  for (const day of plan?.days ?? []) {
    if (day.date < today) continue;
    for (const meal of day.meals) {
      for (const name of mealIngredients(meal, ingredients).missing) {
        const key = nameKey(name);
        const entry = items.get(key) ?? { name, count: 0 };
        entry.count++;
        items.set(key, entry);
      }
    }
  }
  return [...items.values()];
}

export const shareText = (items) => ["냉털 장보기", ...items.map((item) => `- ${item.name}`)].join("\n");

/** 일반 검색 링크예요. 재료 이름만 보내요. (제휴·수익 없음) */
export function shopLinks(name) {
  const query = encodeURIComponent(searchTerm(name));
  return [
    { label: "컬리에서 찾기", store: "kurly", url: `https://www.kurly.com/search?sword=${query}` },
    { label: "네이버에서 찾기", store: "naver", url: `https://search.shopping.naver.com/search/all?query=${query}` },
  ];
}

// ---------- 식단 ----------

const hasKcal = (value) => Number.isInteger(value) && value > 0;

export const kcalText = (value) => (hasKcal(value) ? `약 ${value.toLocaleString("ko-KR")} kcal` : "");

/** 모든 끼니에 값이 있을 때만 하루 합계를 내요. */
export function dayKcal(day) {
  if (!day.meals.length || !day.meals.every((meal) => hasKcal(meal.kcal))) return null;
  return day.meals.reduce((sum, meal) => sum + meal.kcal, 0);
}

export function todayConditions({ allergies, dislikes, notes }) {
  return { ...DEFAULT_CONDITIONS, allergies, dislikes, notes, days: 1, mealsPerDay: 1 };
}

const words = (text) => String(text ?? "").split(/[,，、/;·\n]+/).map((word) => word.trim()).filter(Boolean);

/** 식단을 만든 뒤에 알레르기가 새로 추가됐는지 */
export function allergiesChanged(plan, allergies) {
  const applied = new Set(words(plan?.conditions?.allergies));
  return words(allergies).some((word) => !applied.has(word));
}

// 로그인·승인 전에 보여주는 고정 예시 (AI 호출 없음)
const sampleMeal = (slot, name, cookMinutes, kcal, usedIngredients, missingIngredients, steps) =>
  ({ slot, name, cookMinutes, kcal, usedIngredients, missingIngredients, steps, warnings: [] });

export const SAMPLE_PLAN = {
  days: [
    {
      date: "2026-01-01",
      meals: [
        sampleMeal("점심", "계란볶음밥", 15, 520, ["계란", "밥", "대파"], [],
          ["대파를 잘게 썰어 기름에 볶아요.", "계란을 풀어 넣고 저어요.", "밥을 넣고 소금으로 간해 볶아요."]),
        sampleMeal("저녁", "두부된장국", 25, 320, ["두부", "애호박"], ["된장"],
          ["물을 끓이고 된장을 풀어요.", "애호박을 넣고 5분 끓여요.", "두부를 넣고 한소끔 더 끓여요."]),
      ],
    },
    {
      date: "2026-01-02",
      meals: [
        sampleMeal("점심", "김치우동", 20, 480, ["김치", "대파"], ["우동면"],
          ["김치를 볶다가 물을 부어요.", "우동면을 넣고 끓여요.", "대파를 올려요."]),
        sampleMeal("저녁", "애호박전", 20, 350, ["애호박", "계란"], ["부침가루"],
          ["애호박을 둥글게 썰어요.", "부침가루와 계란물을 입혀요.", "팬에 노릇하게 부쳐요."]),
      ],
    },
  ],
};

// ---------- 추천을 식단에 넣기 (서버와 화면이 같이 써요) ----------

const SLOTS = ["아침", "점심", "저녁", "간식"];
const NEW_PLAN_DAYS = 7;

const shiftDay = (day, count) => new Date((dayNumber(day) + count) * 86_400_000).toISOString().slice(0, 10);
const upcoming = (plan, today) => (plan?.days ?? []).filter((day) => day.date >= today);

/** 넣을 수 있는 날짜와 끼니. 앞으로의 식단이 없으면 오늘부터 7일의 빈 자리. */
export function placeOptions(plan, today) {
  const days = upcoming(plan, today);
  if (days.length) return days;
  return Array.from({ length: NEW_PLAN_DAYS }, (_, i) => ({ date: shiftDay(today, i), meals: SLOTS.map((slot) => ({ slot })) }));
}

/** 이 날짜에는 유통기한이 지나는 재료 안내 (식단 생성 때의 문구와 같게) */
function expiryWarnings(meal, date, ingredients) {
  return meal.usedIngredients
    .map((name) => findOwned(name, ingredients))
    .filter((owned) => owned?.expiry && owned.expiry < date)
    .map(expiryWarning);
}

/**
 * 고른 자리 하나만 추천으로 바꾼 새 식단을 만들어요. 넣을 수 없으면 오류.
 * allergies: 지금 설정된 알레르기. 추천이 모두 제외한 경우에만 넣어요.
 */
export function placeSuggestion(plan, suggestion, { date, slot, today, ingredients, allergies }) {
  if (!suggestion) throw new Error("넣을 추천이 없어요. 다시 추천받아 주세요.");
  if (suggestion.date < today) throw new Error("지난 추천이에요. 다시 추천받아 주세요.");
  if (allergiesChanged(suggestion, allergies)) {
    throw new Error("이 추천에는 지금의 알레르기 설정이 반영되지 않았어요. 다시 추천받아 주세요.");
  }
  if (date < today) throw new Error("오늘 이후의 자리를 골라 주세요.");
  const target = placeOptions(plan, today).find((day) => day.date === date);
  const index = target?.meals.findIndex((meal) => meal.slot === slot) ?? -1;
  if (index < 0) throw new Error("고른 자리가 식단에 없어요. 다시 골라 주세요.");

  const applied = suggestion.conditions?.allergies ?? "";
  const meal = {
    ...suggestion.meal,
    slot,
    allergies: applied,
    warnings: expiryWarnings(suggestion.meal, date, ingredients),
  };
  if (!upcoming(plan, today).length) {
    // 끝난 식단을 통째로 대신할 때만 지난 식단으로 남겨요.
    return replacePlan(plan, {
      days: [{ date, meals: [meal] }],
      notes: suggestion.notes ?? "",
      excluded: suggestion.excluded,
      conditions: { allergies: applied },
    });
  }
  const { suggestion: _, ...rest } = plan;
  return putMeal(rest, date, index, meal);
}

/** 한 자리만 바꿔요. 식단 전체에는 모든 끼니가 제외한 알레르기만 남겨요. */
function putMeal(plan, date, index, meal) {
  const shared = new Set(words(meal.allergies));
  return {
    ...plan,
    days: plan.days.map((day) => (day.date === date ? { ...day, meals: day.meals.map((m, i) => (i === index ? meal : m)) } : day)),
    conditions: { allergies: words(plan.conditions?.allergies).filter((word) => shared.has(word)).join(", ") },
  };
}

// ---------- 다른 메뉴와 지난 식단 (서버와 화면이 같이 써요) ----------

export const mealAt = (plan, date, slot) => plan?.days.find((day) => day.date === date)?.meals.find((meal) => meal.slot === slot);

/** "다른 메뉴"로 받은 끼니를 그 자리에 넣어요. 추천과 지난 식단은 그대로예요. */
export function replaceMeal(plan, { date, slot, today, meal, allergies }) {
  const index = plan?.days.find((day) => day.date === date)?.meals.findIndex((m) => m.slot === slot) ?? -1;
  if (index < 0 || date < today) throw new Error("바꿀 자리가 식단에 없어요. 새로고침해 주세요.");
  return putMeal(plan, date, index, { ...meal, slot, allergies });
}

export const HISTORY_LIMIT = 5;

/** 지난 식단. 최근 것이 앞이에요. */
export const pastPlans = (plan) =>
  (Array.isArray(plan?.history) ? plan.history : []).filter((past) => isPlan(past) && past.days.length);

/** 식단을 통째로 바꿀 때 이전 식단을 지난 식단 앞에 남겨요. 추천은 남기지 않아요. */
export function replacePlan(old, next) {
  let history = pastPlans(old);
  if (old?.days?.length) {
    const { history: _, suggestion: __, ...past } = old;
    history = [past, ...history].slice(0, HISTORY_LIMIT);
  }
  return history.length ? { ...next, history } : next;
}
