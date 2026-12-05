import { daysBetween, localDay, parseDay } from "./dates.js";
import { AppError } from "./errors.js";

export const LIMITS = {
  maxPhotos: 5,
  // Vercel 함수의 요청 본문 한도(4.5MB) 안에 5장이 들어가야 해요.
  maxImageBase64: 800_000, // 사진 1장 (브라우저에서 축소 후). public/lib.js 의 MAX_IMAGE_BASE64 와 같게
  recognizeBody: 4_200_000, // 바이트
  planBody: "100kb",
  maxIngredients: 100,
  name: 40,
  quantity: 30,
  shortText: 200,
  notes: 500,
  checked: 200,
  checkedName: 60,
  menuName: 80,
  days: [1, 7],
  meals: [1, 4],
  minutes: [5, 240],
};

const bad = (message) => new AppError(400, message);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const SIGNATURES = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  "image/webp": (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
};

export function validateRecognizeRequest(body) {
  const images = body?.images;
  if (!Array.isArray(images) || images.length === 0) throw bad("사진을 한 장 이상 선택해 주세요.");
  if (images.length > LIMITS.maxPhotos) throw bad(`사진은 최대 ${LIMITS.maxPhotos}장까지 보낼 수 있어요.`);
  return {
    images: images.map((image) => {
      if (!isObject(image) || typeof image.data !== "string" || !Object.hasOwn(SIGNATURES, image.mediaType)) {
        throw bad("지원하지 않는 사진 형식이에요.");
      }
      const { data, mediaType } = image;
      if (data.length > LIMITS.maxImageBase64) throw new AppError(413, "사진 한 장의 용량이 너무 커요. 새로고침한 뒤 다시 골라 주세요.");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) throw bad("사진 데이터가 올바르지 않아요.");
      if (!SIGNATURES[mediaType](Buffer.from(data.slice(0, 32), "base64"))) {
        throw bad("사진 데이터가 올바르지 않아요.");
      }
      return { data, mediaType };
    }),
  };
}

function text(value, max, label) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw bad(`${label} 형식이 올바르지 않아요.`);
  // 눈에 보이지 않는 제어 문자는 버려요. (NUL 은 DB 에 저장할 수도 없어요)
  const trimmed = value.replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (trimmed.length > max) throw bad(`${label}은(는) ${max}자까지 입력할 수 있어요.`);
  return trimmed;
}

/** 알레르기 칸은 줄바꿈이 구분자라서 쉼표로 바꾼 뒤 정리해요. */
function listText(value, max, label) {
  return text(typeof value === "string" ? value.replace(/[\r\n]+/g, ",") : value, max, label);
}

function integer(value, [min, max], label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw bad(`${label}은(는) ${min}~${max} 사이의 숫자여야 해요.`);
  }
  return value;
}

export function validatePlanRequest(body, now) {
  if (!isObject(body) || !isObject(body.conditions)) throw bad("요청 형식이 올바르지 않아요.");
  const { ingredients, conditions, startDate } = body;

  // 브라우저의 "오늘"을 쓰되, 시차를 넘어서는 값은 거절해요.
  if (parseDay(startDate) === null || Math.abs(daysBetween(localDay(now), startDate)) > 2) {
    throw bad("시작 날짜가 올바르지 않아요. 기기의 날짜를 확인해 주세요.");
  }
  if (!Array.isArray(ingredients) || ingredients.length === 0) throw bad("재료를 한 개 이상 입력해 주세요.");
  if (ingredients.length > LIMITS.maxIngredients) throw bad(`재료는 ${LIMITS.maxIngredients}개까지 가능해요.`);

  return { startDate, ingredients: cleanIngredients(ingredients), conditions: cleanConditions(conditions) };
}

function cleanIngredients(ingredients, draft = false) {
  return ingredients.map((item) => {
    if (!isObject(item)) throw bad("재료 형식이 올바르지 않아요.");
    const name = text(item.name, LIMITS.name, "재료 이름");
    if (!draft && !name) throw bad("이름이 비어 있는 재료가 있어요.");
    const expiry = item.expiry ?? "";
    if (expiry !== "" && parseDay(expiry) === null) throw bad(`'${name}'의 유통기한이 올바르지 않아요.`);
    return {
      name, quantity: text(item.quantity, LIMITS.quantity, "수량"), expiry,
      ...(item.estimated === true && expiry && { estimated: true }),
      ...(draft && { confidence: item.confidence === "low" ? "low" : "high" }),
    };
  });
}

function cleanConditions(conditions) {
  const maxMinutes = conditions.maxMinutes ?? null;
  return {
  allergies: listText(conditions.allergies, LIMITS.shortText, "알레르기"),
  dislikes: listText(conditions.dislikes, LIMITS.shortText, "싫어하는 음식"),
  notes: text(conditions.notes, LIMITS.notes, "추가 요청"),
  maxMinutes: maxMinutes === null ? null : integer(maxMinutes, LIMITS.minutes, "최대 조리 시간"),
  days: integer(conditions.days ?? 3, LIMITS.days, "일수"),
  mealsPerDay: integer(conditions.mealsPerDay ?? 2, LIMITS.meals, "하루 끼니 수"),
  };
}

export function validatePlaceRequest(body, now) {
  if (!isObject(body) || typeof body.id !== "string" || parseDay(body.date) === null || typeof body.slot !== "string" ||
      parseDay(body.today) === null || Math.abs(daysBetween(localDay(now), body.today)) > 2) {
    throw bad("넣을 날짜와 끼니를 확인해 주세요.");
  }
  const { id, date, slot, today } = body;
  return { id, date, slot, today, allergies: listText(body.allergies, LIMITS.shortText, "알레르기") };
}

/** "다른 메뉴": 식단을 만들 때의 입력에 바꿀 자리와 지금 메뉴 이름을 더해요. */
export function validateSwapRequest(body, now) {
  const input = validatePlanRequest(body, now);
  const { date, slot } = body;
  const current = text(body.current, LIMITS.menuName, "메뉴 이름");
  if (parseDay(date) === null || date < input.startDate || !["아침", "점심", "저녁", "간식"].includes(slot) || !current) {
    throw bad("바꿀 날짜와 끼니를 확인해 주세요.");
  }
  return { ...input, date, slot, current };
}

export function validateDraft(body) {
  if (!isObject(body) || !isObject(body.conditions) || !Array.isArray(body.ingredients) ||
      body.ingredients.length > LIMITS.maxIngredients) throw bad("저장할 재료와 조건을 확인해 주세요.");
  return {
    ingredients: cleanIngredients(body.ingredients, true),
    conditions: cleanConditions(body.conditions),
    reviewed: body.reviewed === true,
    checked: cleanChecked(body.checked ?? []),
  };
}

/** 장보기에서 체크한 재료 이름 */
function cleanChecked(checked) {
  if (!Array.isArray(checked) || checked.length > LIMITS.checked ||
      checked.some((name) => typeof name !== "string" || name.trim().length > LIMITS.checkedName)) {
    throw bad("장보기 체크 상태를 확인해 주세요.");
  }
  return [...new Set(checked.map((name) => name.trim()).filter(Boolean))];
}
