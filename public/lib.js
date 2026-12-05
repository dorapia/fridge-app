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
  servings: null, // 비우면 나 + 공유 멤버 수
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

export const shareText = (items) => ["집밥노트 장보기", ...items.map((item) => `- ${item.name}`)].join("\n");

export const SHOPPING_PREFERENCES = { price: "가격 낮은순", quality: "프리미엄", organic: "유기농" };
const PREFERENCE_WORD = { price: "", quality: " 프리미엄", organic: " 유기농" };

/** 상품 조회와 같은 검색어(재료 이름 + 검색 조건)예요. */
export const shoppingKeyword = (name, preference = "price") => searchTerm(name) + (PREFERENCE_WORD[preference] ?? "");

/** 쿠팡 일반 검색 링크. 재료 이름과 검색 조건만 보내요. (제휴·수익 없음) */
export const coupangSearchUrl = (name, preference = "price") =>
  `https://www.coupang.com/np/search?q=${encodeURIComponent(shoppingKeyword(name, preference))}`;

/** 구매 완료한 항목은 아래로, 해제하면 원래 순서로 돌아가요. */
export function orderShopping(items, checked) {
  const done = new Set(checked);
  return [...items.filter((item) => !done.has(item.name)), ...items.filter((item) => done.has(item.name))];
}

// ---------- 재료 양 ----------

const AMOUNT_PATTERN = /^(반|\d+(?:\.\d+)?|\d+\/\d+)\s*([^\d\s]{1,6})$/;
const UNIT_SCALE = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };

/** "1모", "반 모", "0.5 모", "1/2모", "300g" 을 { value, unit } 으로. 모르면 null. */
export function parseAmount(text) {
  const match = AMOUNT_PATTERN.exec(String(text ?? "").trim());
  if (!match) return null;
  const [, raw, unit] = match;
  const value = raw === "반" ? 0.5 : raw.includes("/") ? Number(raw.split("/")[0]) / Number(raw.split("/")[1]) : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit };
}

const base = ({ value, unit }) => {
  const [baseUnit, scale] = UNIT_SCALE[unit.toLowerCase()] ?? [unit, 1];
  return { value: value * scale, unit: baseUnit };
};

export const formatNumber = (value) => String(Math.round(value * 100) / 100);

/** 1인분 양에 인원수를 곱한 표시. 값이 없으면 "". */
export function scaledAmount(amount, servings = 1) {
  if (!amount || !(amount.quantity > 0) || !amount.unit) return "";
  return `${formatNumber(amount.quantity * servings)}${amount.unit}`;
}

/**
 * 요리한 뒤 남은 양을 미리 채워요. 보유량과 사용량의 단위가 같을 때만 계산하고,
 * 모르거나 다 쓴 경우에는 빈칸("")이에요. (빈칸은 기존 수량을 그대로 둬요)
 */
export function remainingAmount(owned, amount, servings = 1) {
  const have = parseAmount(owned);
  if (!have || !amount || !(amount.quantity > 0)) return "";
  const used = parseAmount(`${amount.quantity * servings}${amount.unit}`);
  if (!used) return "";
  const [a, b] = [base(have), base(used)];
  if (a.unit !== b.unit) return "";
  const left = (a.value - b.value) / (base({ value: 1, unit: have.unit }).value);
  return left > 1e-9 ? `${formatNumber(left)}${have.unit}` : "";
}

/** 메뉴 재료 이름에 맞는 1인분 양 */
export function amountFor(meal, name) {
  const key = nameKey(name);
  return (meal?.amounts ?? []).find((amount) => nameKey(amount.name) === key) ?? null;
}

/**
 * '요리했어요' 표의 값을 냉장고에 반영해요.
 * remaining: { id: "남은 양" } (빈칸은 그대로), used: 다 쓴 재료 id 들
 */
export function applyCooking(ingredients, { remaining = {}, used = [] }) {
  const done = new Set(used);
  let updated = 0;
  const left = [];
  for (const item of ingredients) {
    if (done.has(item.id)) continue;
    const next = String(remaining[item.id] ?? "").trim().slice(0, 30);
    if (next && next !== item.quantity) {
      left.push({ ...item, quantity: next });
      updated++;
    } else left.push(item);
  }
  return { ingredients: left, updated, removed: ingredients.length - left.length };
}

// ---------- 영양 ----------

/** 탄·단·지 g 이 모두 있을 때만 열량 비율(%)을 합이 100 이 되게 나눠요. */
export function macroRatios(nutrition) {
  const grams = [nutrition?.carbs, nutrition?.protein, nutrition?.fat];
  if (!grams.every((value) => Number.isInteger(value) && value >= 0)) return null;
  const energy = [grams[0] * 4, grams[1] * 4, grams[2] * 9];
  const total = energy.reduce((sum, value) => sum + value, 0);
  if (!total) return null;
  const exact = energy.map((value) => (value / total) * 100);
  const percent = exact.map(Math.floor);
  const order = [0, 1, 2].sort((a, b) => (exact[b] - percent[b]) - (exact[a] - percent[a]));
  for (const index of order.slice(0, 100 - percent.reduce((sum, value) => sum + value, 0))) percent[index]++;
  return { grams, percent };
}

/** 하루 예정 칼로리(1인). 값이 있는 끼니만 더하고, 몇 끼인지도 알려요. */
export function plannedKcal(meals) {
  const known = meals.filter((meal) => hasKcal(meal.kcal));
  return known.length ? { total: known.reduce((sum, meal) => sum + meal.kcal, 0), known: known.length, all: meals.length } : null;
}

// ---------- 식단 ----------

const hasKcal = (value) => Number.isInteger(value) && value > 0;

export const kcalText = (value) => (hasKcal(value) ? `약 ${value.toLocaleString("ko-KR")} kcal` : "");

/** 모든 끼니에 값이 있을 때만 하루 합계를 내요. */
export function dayKcal(day) {
  if (!day.meals.length || !day.meals.every((meal) => hasKcal(meal.kcal))) return null;
  return day.meals.reduce((sum, meal) => sum + meal.kcal, 0);
}

export function todayConditions({ allergies, dislikes, notes, servings = null }) {
  return { ...DEFAULT_CONDITIONS, allergies, dislikes, notes, servings, days: 1, mealsPerDay: 1 };
}

const words = (text) => String(text ?? "").split(/[,，、/;·\n]+/).map((word) => word.trim()).filter(Boolean);

/** 쉼표 목록 여러 개를 겹치지 않게 합쳐요. (공유 멤버의 알레르기·싫어하는 음식) */
export const joinLists = (...values) => [...new Set(values.flatMap(words))].join(", ");

/** 싫어하는 음식이 메뉴 이름이나 재료에 그대로 들어 있는지 (보조 검사) */
export function findDislikes(meal, dislikes) {
  const names = [meal.name, ...(meal.usedIngredients ?? []), ...(meal.missingIngredients ?? [])].map((name) => String(name).replace(/\s+/g, ""));
  return words(dislikes).filter((word) => names.some((name) => name.includes(word.replace(/\s+/g, ""))));
}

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

// ---------- 식단의 자리 (서버와 화면이 같이 써요) ----------

export const SLOTS = ["아침", "점심", "저녁", "간식"];
export const PLACE_DAYS = 7;

export const shiftDay = (day, count) => new Date((dayNumber(day) + count) * 86_400_000).toISOString().slice(0, 10);
const upcoming = (plan, today) => (plan?.days ?? []).filter((day) => day.date >= today);
const bySlot = (a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot);

/** 넣을 수 있는 날짜(오늘부터 7일)와 끼니. 이미 있는 메뉴 이름도 알려요. */
export function placeOptions(plan, today) {
  return Array.from({ length: PLACE_DAYS }, (_, i) => {
    const date = shiftDay(today, i);
    return { date, meals: SLOTS.map((slot) => ({ slot, name: mealAt(plan, date, slot)?.name ?? "" })) };
  });
}

/** 이 날짜에는 유통기한이 지나는 재료 안내 (식단 생성 때의 문구와 같게) */
function expiryWarnings(meal, date, ingredients) {
  return meal.usedIngredients
    .map((name) => findOwned(name, ingredients))
    .filter((owned) => owned?.expiry && owned.expiry < date)
    .map(expiryWarning);
}

const isExpiryWarning = (text) => /이 날짜에는 .*지나요\.$/.test(text);

/** 날짜가 바뀐 끼니의 기한 안내만 다시 계산해요. (조리 시간 안내는 그대로) */
export function warningsFor(meal, date, ingredients) {
  return [...(meal.warnings ?? []).filter((text) => !isExpiryWarning(text)), ...expiryWarnings(meal, date, ingredients ?? [])];
}

/**
 * 한 자리(날짜·끼니)에 메뉴를 넣어요. 없던 날짜는 만들고, 날짜와 끼니 순서를 지켜요.
 * meal.allergies 가 있으면 식단 전체에는 모든 끼니가 제외한 알레르기만 남겨요.
 */
export function setMeal(plan, date, slot, meal) {
  const rest = plan ?? { days: [] };
  const days = rest.days.some((day) => day.date === date) ? rest.days : [...rest.days, { date, meals: [] }];
  const next = {
    ...rest,
    days: days
      .map((day) => (day.date !== date ? day : { ...day, meals: [...day.meals.filter((m) => m.slot !== slot), { ...meal, slot }].sort(bySlot) }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
  };
  if (meal.allergies === undefined) return next;
  const shared = new Set(words(meal.allergies));
  return { ...next, conditions: { ...rest.conditions, allergies: words(rest.conditions?.allergies).filter((word) => shared.has(word)).join(", ") } };
}

/**
 * 고른 자리에 추천을 넣어요. 그 자리에 메뉴가 있으면 바꿔요. 넣을 수 없으면 오류.
 * allergies: 지금 설정된 알레르기. 추천이 모두 제외한 경우에만 넣어요.
 */
export function placeSuggestion(plan, suggestion, { date, slot, today, ingredients, allergies, servings }) {
  if (!suggestion) throw new Error("넣을 추천이 없어요. 다시 추천받아 주세요.");
  if (suggestion.date < today) throw new Error("지난 추천이에요. 다시 추천받아 주세요.");
  if (allergiesChanged(suggestion, allergies)) {
    throw new Error("이 추천에는 지금의 알레르기 설정이 반영되지 않았어요. 다시 추천받아 주세요.");
  }
  if (date < today) throw new Error("오늘 이후의 자리를 골라 주세요.");
  if (!placeOptions(plan, today).some((day) => day.date === date) || !SLOTS.includes(slot)) {
    throw new Error("고른 자리에 넣을 수 없어요. 오늘부터 7일 안에서 골라 주세요.");
  }
  const applied = suggestion.conditions?.allergies ?? "";
  const meal = {
    ...suggestion.meal,
    slot,
    allergies: applied,
    ...(Number.isInteger(servings) && { servings }),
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
  return setMeal(rest, date, slot, meal);
}

/**
 * 메뉴를 같은 끼니의 다른 날짜로 옮겨요. 옮길 날짜에 메뉴가 있으면 오류예요.
 * 오늘 이전으로는 옮기지 않고, 기한 안내는 새 날짜로 다시 계산해요.
 */
export function moveMeal(plan, { fromDate, slot, toDate, today, ingredients }) {
  const meal = mealAt(plan, fromDate, slot);
  if (!meal) throw new Error("옮길 메뉴가 식단에 없어요. 새로고침해 주세요.");
  if (dayNumber(toDate) === null) throw new Error("옮길 날짜를 확인해 주세요.");
  if (fromDate < today || toDate < today) throw new Error("오늘 이후의 날짜로만 옮길 수 있어요.");
  if (fromDate === toDate) return plan;
  if (mealAt(plan, toDate, slot)) {
    const [, month, day] = toDate.split("-").map(Number);
    throw new Error(`${month}월 ${day}일 ${slot}에 이미 메뉴가 있어요. 다른 날짜를 골라 주세요.`);
  }
  const without = {
    ...plan,
    days: plan.days
      .map((day) => (day.date === fromDate ? { ...day, meals: day.meals.filter((m) => m.slot !== slot) } : day))
      .filter((day) => day.meals.length),
  };
  return setMeal(without, toDate, slot, { ...meal, warnings: warningsFor(meal, toDate, ingredients) });
}

// ---------- 다른 메뉴와 지난 식단 (서버와 화면이 같이 써요) ----------

export const mealAt = (plan, date, slot) => plan?.days?.find((day) => day.date === date)?.meals.find((meal) => meal.slot === slot);

/** "다른 메뉴"로 받은 끼니를 그 자리에 넣어요. 추천과 지난 식단은 그대로예요. */
export function replaceMeal(plan, { date, slot, today, meal, allergies }) {
  const current = mealAt(plan, date, slot);
  if (!current || date < today) throw new Error("바꿀 자리가 식단에 없어요. 새로고침해 주세요.");
  return setMeal(plan, date, slot, { ...meal, slot, allergies, ...(current.servings && { servings: current.servings }) });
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
