import { allergyNotice } from "./allergy.js";
import {
  DEFAULT_CONDITIONS,
  PLACE_DAYS,
  SAMPLE_PLAN,
  SHOPPING_PREFERENCES,
  SLOTS,
  STORAGE_KEY,
  allergiesChanged,
  amountFor,
  applyCooking,
  coupangSearchUrl,
  dayKcal,
  deletedMessage,
  encodeWithinLimit,
  estimateDays,
  expiryStatus,
  findOwned,
  formatDay,
  kcalText,
  localDay,
  macroRatios,
  makeIngredient,
  mealAt,
  mealIngredients,
  mergeIngredients,
  moveMeal,
  orderShopping,
  parseState,
  placeOptions,
  placeSuggestion,
  plannedKcal,
  remainingAmount,
  replaceMeal,
  replacePlan,
  responseError,
  scaledAmount,
  shareText,
  shiftDay,
  shoppingList,
  sortByExpiry,
  splitNames,
  todayConditions,
  withExpiry,
} from "./lib.js";

// 모델·사용자 문자열은 항상 textContent / value 로만 넣어요. innerHTML 은 쓰지 않아요.

const $ = (selector) => document.querySelector(selector);

let maxPhotos = 5;
let photos = []; // { data, mediaType, url } - 저장하지 않아요
let controller = null;

let state = parseState(null);
let accountId = null;
let offline = false;
let initialized = false;
let pendingDraft = null;
let draftRevision = 0;
let saveTimer;
let saves = Promise.resolve();
let account = {}; // /api/status 의 이름, 로그인 제공자, 남은 횟수
let currentTab = "fridge";
let openedMeal = null; // { date, slot } 내 식단, { suggestion: true }, { shared: true, date, slot }, { chat: message }
let mealServings = null; // 메뉴 화면의 '레시피 인원'
let cooking = false; // '요리했어요' 표를 열었는지
let placing = false; // '식단에 넣기' 칸을 열었는지
let choice = { date: "", slot: "" }; // 추천을 넣을 자리
let removed = []; // 메뉴 화면에서 삭제한 재료. 다시 "있음"으로 담으면 수량·기한까지 되돌려요.
let sampleOpen = false;
let editingId = null; // 표에서 고치는 중인 재료
let pendingDelete = null; // 지울지 묻는 재료 id 들
const selectedIngredients = new Set(); // 냉장고 목록에서 선택한 재료 id (선택 삭제용)

// 공유
let share = { role: "none", members: [], invite: null };
let sharedView = null; // 멤버가 보는 초대한 사람의 냉장고·식단
let fridgeView = "mine";
let planView = "mine";
let inviteLink = null; // 방금 만든 초대 링크 { url, expiresAt }. 원문은 만들 때만 보여요.
let joinToken = null;
let joinPreview = null;

// 식단 달력
let calendarMode = "week";
let selectedDay = localDay();
let visibleMonth = selectedDay.slice(0, 8) + "01";
let moveEditor = null; // "날짜 옮기기"를 연 끼니 "YYYY-MM-DD 저녁"

// 장보기: 같은 재료·조건은 다시 조회하지 않아요(조회마다 포인트가 차감돼요).
const lookups = new Map();
let lookupRequest = null;

// 채팅
let chat = { messages: [], attachment: null, draft: "", choosing: null, loaded: false };
let chatTimer = null;
const chosen = new Map(); // 메시지 id → "12월 6일 저녁" (이 화면에서 정한 것)
const CHAT_POLL_MS = 5000;

// 자주 쓰는 재료
const QUICK = ["계란", "두부", "양파", "대파", "우유", "김치", "감자", "당근", "애호박", "마늘", "돼지고기", "닭고기"];
const isAdminPage = location.pathname === "/admin";
const isPrivacyPage = location.pathname === "/privacy";
const INVITE_KEY = "fridge-app:invite";
const providerNames = { google: "Google", kakao: "카카오", naver: "네이버" };

function accountHeaders(id = accountId) {
  return id ? { "X-Fridge-Account": id } : {};
}

function showAccountError(text = "") {
  $("#account-error").textContent = text;
  $("#account-error").hidden = !text;
}

function save() {
  if (offline) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showMessage("이 브라우저에는 저장할 수 없어요. 새로고침하면 내용이 사라져요.");
    }
  } else if (accountId) {
    const { ingredients, conditions, reviewed, checked, shopping } = state;
    pendingDraft = {
      id: accountId, revision: ++draftRevision,
      body: JSON.stringify({ ingredients, conditions, reviewed, checked: checked.slice(-200), shopping }),
    };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushDraft, 250);
  }
}

function flushDraft() {
  clearTimeout(saveTimer);
  const draft = pendingDraft;
  pendingDraft = null;
  if (!draft) return saves;
  saves = saves.then(async () => {
    if (draft.id !== accountId) return;
    try {
      await requestJson("/api/state", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...accountHeaders(draft.id) },
        body: draft.body,
        keepalive: true,
      });
      showAccountError();
    } catch (error) {
      if (draft.id !== accountId) return;
      showAccountError(error.message);
      if ([401, 403, 409].includes(error.status)) void refreshStatus();
      else if (draft.revision === draftRevision) pendingDraft = draft;
    }
  });
  return saves;
}

function el(tag, { dataset, ...props } = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  // dataset 은 읽기 전용 속성이라 값만 옮겨요.
  if (dataset) Object.assign(node.dataset, dataset);
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false && child !== ""));
  return node;
}

const note = (className, textContent) => el("p", { className, textContent });
const button = (textContent, onclick, className = "", extra = {}) => el("button", { type: "button", className, textContent, onclick, ...extra });

function showMessage(text, kind = "error") {
  const box = $("#message");
  box.textContent = text;
  box.className = kind === "info" ? "message info" : "message";
  box.hidden = !text;
  if (text) box.scrollIntoView?.({ block: "nearest" });
}

// ---------- 메뉴와 화면 ----------

// 하위 화면이 어느 메뉴에 속하는지
const PARENT_TAB = {
  fridge: "fridge", review: "fridge", photo: "fridge", conditions: "fridge",
  plan: "plan", meal: "plan", shopping: "shopping", chat: "chat", my: "my", join: "my",
};

function setMenu(open, restoreFocus = false) {
  $("#main-menu").hidden = !open;
  $("#menu-toggle").setAttribute("aria-expanded", String(open));
  if (open) ($("#main-menu").querySelector?.("[aria-current]") ?? $("#main-menu").querySelector?.("button"))?.focus?.();
  else if (restoreFocus) $("#menu-toggle").focus?.();
}

function showTab(name, message = "") {
  currentTab = name;
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== name;
  const parent = name === "meal" && openedMeal?.suggestion ? "fridge" : name === "meal" && openedMeal?.chat ? "chat" : PARENT_TAB[name];
  for (const item of document.querySelectorAll("[data-tab]")) {
    if (item.dataset.tab === parent) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  showMessage(message, "info");
  cooking = false;
  placing = false;
  editingId = null;
  pendingDelete = null;
  moveEditor = null;
  selectedIngredients.clear();
  $("#add-status").textContent = "";
  if (name !== "chat") stopChat();
  // 다른 화면에서 바뀐 내용을 반영해요.
  if (name === "fridge" || name === "review") renderFridge();
  if (name === "plan") renderPlan();
  if (name === "meal") renderMeal();
  if (name === "shopping") renderShopping();
  if (name === "chat") startChat();
  if (name === "join") renderJoin();
  // 조건, 마이, 요청 칸은 같은 저장값이라 화면을 바꿀 때마다 다시 채워요.
  fillConditions();
  if (name === "my") renderMy();
  window.scrollTo(0, 0);
  document.querySelector(`[data-panel="${name}"] h1`)?.focus?.();
}

function startLoading(text, info) {
  const startedAt = Date.now();
  const tick = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    $("#loading-elapsed").textContent = `${seconds}초 지남 · ${seconds < 60 ? "화면을 켜 두세요" : "몇 분 걸릴 수 있어요. 화면을 켜 두세요"}`;
  };
  tick();
  $("#loading-text").textContent = text;
  $("#loading-info").replaceChildren(...(info ?? []));
  $("#loading-info").hidden = !info?.length;
  $("#loading").hidden = false;
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    $("#loading").hidden = true;
  };
}

async function api(path, body, loadingText, loadingInfo) {
  controller = new AbortController();
  const stopLoading = startLoading(loadingText, loadingInfo);
  document.querySelector("main").setAttribute("aria-busy", "true");
  const startedAt = Date.now();
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...accountHeaders() },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // 응답 본문을 받는 중에 취소할 수도 있어서 AbortError 는 그대로 넘겨요.
    const data = await response.json().catch((error) => {
      if (error.name === "AbortError") throw error;
      return null;
    });
    if ([401, 403, 409].includes(response.status)) void refreshStatus();
    const failure = responseError(response.status, data);
    if (failure) throw new Error(failure);
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("취소했어요.");
    if (error instanceof TypeError) {
      throw new Error(
        Date.now() - startedAt > 30_000
          ? "기다리는 중에 연결이 끊겼어요. 화면을 켜 둔 채로 다시 시도해 주세요."
          : "서버에 연결하지 못했어요. 인터넷 연결이나 서버 상태를 확인해 주세요.",
      );
    }
    throw error;
  } finally {
    stopLoading();
    document.querySelector("main").removeAttribute("aria-busy");
    controller = null;
    void refreshUsage();
  }
}

// ---------- 1. 사진 ----------

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // 일부 브라우저는 <img> 로만 열 수 있는 형식이 있어요.
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

async function encodeJpeg(source, maxSide, quality) {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = el("canvas", {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  });
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("encode failed");
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return { data: dataUrl.slice(dataUrl.indexOf(",") + 1), blob };
}

/** 긴 변과 용량을 줄이고 JPEG 로 바꿔요. */
async function prepare(file) {
  const source = await decode(file);
  try {
    const encoded = await encodeWithinLimit((side, quality) => encodeJpeg(source, side, quality));
    if (!encoded) throw new Error("too large");
    return { data: encoded.data, mediaType: "image/jpeg", url: URL.createObjectURL(encoded.blob) };
  } finally {
    source.close?.();
  }
}

async function addFiles(files) {
  showMessage("");
  const problems = [];
  for (const file of files) {
    if (photos.length >= maxPhotos) {
      problems.push(`사진은 최대 ${maxPhotos}장까지예요. 나머지는 제외했어요.`);
      break;
    }
    try {
      const photo = await prepare(file);
      // 동시에 두 번 선택해도 개수 제한을 지켜요.
      if (photos.length < maxPhotos) photos.push(photo);
    } catch {
      problems.push(
        /\.hei[cf]$/i.test(file.name) || /hei[cf]/i.test(file.type)
          ? `'${file.name}': 이 브라우저는 HEIC 사진을 열 수 없어요. JPG나 PNG로 바꾸거나, 아이폰 설정 > 카메라 > 포맷을 '높은 호환성'으로 바꿔 주세요.`
          : `'${file.name}': 열 수 없는 파일이에요. JPG나 PNG 사진을 골라 주세요.`,
      );
    }
    renderPhotos();
  }
  if (problems.length) showMessage(problems.join(" "));
}

function renderPhotos() {
  $("#photos").replaceChildren(
    ...photos.map((photo, index) =>
      el("li", {},
        el("img", { src: photo.url, alt: `선택한 사진 ${index + 1}` }),
        button("빼기", () => {
          URL.revokeObjectURL(photo.url);
          photos = photos.filter((p) => p !== photo);
          renderPhotos();
        }))),
  );
  $("#recognize").disabled = photos.length === 0;
}

async function recognize() {
  showMessage("");
  try {
    const { ingredients } = await api(
      "/api/recognize",
      { images: photos.map(({ data, mediaType }) => ({ data, mediaType })) },
      "사진에서 재료를 찾고 있어요…",
    );
    const before = state.ingredients.length;
    state.ingredients = mergeIngredients(state.ingredients, ingredients).slice(0, 100);
    state.reviewed = false;
    save();
    for (const photo of photos) URL.revokeObjectURL(photo.url);
    photos = [];
    renderPhotos();
    const added = state.ingredients.length - before;
    if (ingredients.length === 0) showTab("fridge", "사진에서 재료를 찾지 못했어요. 직접 추가해 주세요.");
    else showTab("review", `재료 ${added}개를 추가했어요. 빠지거나 틀린 것이 없는지 확인해 주세요.`);
  } catch (error) {
    showMessage(error.message);
  }
}

// ---------- 2. 냉장고 ----------

const soonest = () => {
  const today = localDay();
  return sortByExpiry(state.ingredients).filter((item) => item.name.trim() && expiryStatus(item.expiry, today)?.level === "soon");
};

/** 표의 기한 칸: 미입력, 기한 지남, 오늘까지, N일 남음, 12/24 */
function expiryLabel(item, today = localDay()) {
  const status = expiryStatus(item.expiry, today);
  if (!status) return "미입력";
  const label = status.days < 0 ? "기한 지남" : status.days === 0 ? "오늘까지" : status.days <= 3 ? `${status.days}일 남음` : item.expiry.slice(5).replace("-", "/");
  return (item.estimated ? "예상 · " : "") + label;
}

/** review: false 는 유통기한만 바꾼 경우예요. 확인한 재료(이름·수량)는 그대로예요. */
function changed({ review = true } = {}) {
  if (review) state.reviewed = false;
  save();
  renderFridgeStatus();
}

const sameName = (a, b) => a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();

/** 표의 행 아래에서 고쳐요. 적용을 눌러야 바뀌어요. */
function editRow(item, columns) {
  const name = el("input", { name: "name", required: true, maxLength: 40, value: item.name, autocomplete: "off" });
  const quantity = el("input", { name: "quantity", maxLength: 30, value: item.quantity, autocomplete: "off" });
  const expiry = el("input", { name: "expiry", type: "date", value: item.expiry });
  const estimate = [];
  if (item.estimated) {
    estimate.push(note("sub", "예상 기한이에요. 실제 포장 기한과 다를 수 있어요. 날짜를 고치면 직접 넣은 기한이 돼요."));
  } else if (!item.expiry && estimateDays(item.name) !== null) {
    estimate.push(button("예상 기한 넣기 (오늘 산 경우)", () => {
      Object.assign(item, withExpiry(item, localDay()));
      changed({ review: false });
      renderIngredients();
    }));
  }
  const form = el("form", {
    onsubmit: (event) => {
      event.preventDefault();
      const nextName = name.value.trim();
      const nextQuantity = quantity.value.trim();
      if (!nextName) return showMessage("재료 이름을 입력해 주세요.");
      if (state.ingredients.some((other) => other !== item && sameName(other.name, nextName))) {
        return showMessage("이미 같은 이름의 재료가 있어요.");
      }
      const renamed = nextName !== item.name;
      let nextExpiry = expiry.value;
      let estimated = item.estimated === true && nextExpiry === item.expiry;
      // 이름이 바뀌면 이전 이름의 예상 기한은 버려요.
      if (renamed && estimated) {
        nextExpiry = "";
        estimated = false;
      }
      const review = renamed || nextQuantity !== item.quantity;
      Object.assign(item, { name: nextName, quantity: nextQuantity, expiry: nextExpiry, ...(renamed && { confidence: "high" }) });
      if (!estimated) delete item.estimated;
      editingId = null;
      changed({ review });
      renderIngredients();
      showMessage("재료를 수정했어요.", "info");
    },
  },
  el("div", { className: "fields" }, el("label", {}, "재료 이름", name), el("label", {}, "수량", quantity)),
  el("label", {}, "기한", expiry),
  ...estimate,
  el("div", { className: "row" },
    el("button", { type: "submit", className: "primary", textContent: "적용" }),
    button("취소", () => {
      editingId = null;
      renderIngredients();
    }),
    button("이 재료 삭제", () => askDelete([item.id]), "danger")));
  return el("tr", { className: "edit-row" }, el("td", { colSpan: columns }, form));
}

/** 재료 표. 냉장고와 재료 확인 화면이 같이 써요. 공유받은 냉장고는 읽기만 해요. */
function ingredientTable(items, { editable }) {
  const today = localDay();
  const columns = editable ? 5 : 3;
  const rows = sortByExpiry(items).flatMap((item) => {
    const selected = editable && selectedIngredients.has(item.id);
    const status = expiryStatus(item.expiry, today);
    const cells = [
      el("td", {}, el("b", { textContent: item.name || "(이름 없음)" }),
        item.confidence === "low" && el("span", { className: "low", textContent: "확실하지 않아요" })),
      el("td", { textContent: item.quantity || "—" }),
      el("td", { className: status?.level === "expired" ? "expired" : "", textContent: expiryLabel(item, today) }),
    ];
    if (editable) {
      cells.unshift(el("td", {}, el("input", {
        type: "checkbox", className: "ingredient-select", checked: selected, ariaLabel: `${item.name || "이름 없음"} 선택`,
        onclick: (event) => event.stopPropagation?.(),
        onchange: (event) => {
          if (event.target.checked) selectedIngredients.add(item.id);
          else selectedIngredients.delete(item.id);
          renderIngredients();
        },
      })));
      cells.push(el("td", {}, button("수정", (event) => {
        event?.stopPropagation?.();
        toggleEdit(item.id);
      }, "", { ariaExpanded: String(editingId === item.id) })));
    }
    const row = el("tr", {
      className: ["item-row", selected && "selected"].filter(Boolean).join(" "),
      onclick: editable ? (event) => {
        if (event.target?.closest?.("input, button, a")) return;
        toggleEdit(item.id);
      } : null,
    }, ...cells);
    return editable && editingId === item.id ? [row, editRow(item, columns)] : [row];
  });
  const head = editable
    ? [el("th", { scope: "col" }, el("span", { ariaLabel: "삭제 선택", textContent: "✓" })), "재료", "수량", "기한", el("span", { ariaLabel: "수정" })]
    : ["재료", "수량", "기한"];
  const colgroup = el("colgroup", {}, ...(editable
    ? ["select", "name", "amount", "expiry", "edit"] : ["name", "amount", "expiry"]).map((className) => el("col", { className })));
  return el("table", { className: "ingredients", ariaLabel: "냉장고 재료" },
    colgroup,
    el("thead", {}, el("tr", {}, ...head.map((cell) => (typeof cell === "string" ? el("th", { scope: "col", textContent: cell }) : cell.tagName === "TH" ? cell : el("th", { scope: "col" }, cell))))),
    el("tbody", {}, ...rows));
}

function toggleEdit(id) {
  editingId = editingId === id ? null : id;
  pendingDelete = null;
  renderIngredients();
  if (editingId) document.querySelector(".edit-row input")?.focus?.();
}

function askDelete(ids) {
  pendingDelete = ids;
  renderIngredients();
  document.querySelector("[data-confirm-delete]")?.focus?.();
}

function confirmDelete() {
  const ids = new Set(pendingDelete ?? []);
  const count = state.ingredients.filter((item) => ids.has(item.id)).length;
  state.ingredients = state.ingredients.filter((item) => !ids.has(item.id));
  pendingDelete = null;
  editingId = null;
  selectedIngredients.clear();
  changed();
  renderFridge();
  showMessage(`재료 ${count}개를 지웠어요.`, "info");
}

/** 선택 도구, 표, 삭제 확인. 두 화면(냉장고, 재료 확인)에 같은 표를 그려요. */
function inventory() {
  const total = state.ingredients.length;
  if (!total) return [];
  const count = [...selectedIngredients].filter((id) => state.ingredients.some((item) => item.id === id)).length;
  const selectAll = el("input", {
    type: "checkbox", className: "select-all", checked: count === total, indeterminate: count > 0 && count < total,
    onchange: (event) => {
      selectedIngredients.clear();
      if (event.target.checked) for (const item of state.ingredients) selectedIngredients.add(item.id);
      renderIngredients();
    },
  });
  return [
    el("div", { className: "ingredient-toolbar" },
      el("label", { className: "check" }, selectAll, "전체 선택"),
      el("span", { className: "count", role: "status", textContent: count ? `${count}개 선택` : `재료 ${total}개` }),
      button(count ? `선택한 ${count}개 삭제` : "선택 삭제", () => askDelete([...selectedIngredients]), "danger", { disabled: count === 0 })),
    ingredientTable(state.ingredients, { editable: true }),
    pendingDelete && el("div", { className: "confirm-delete", role: "group", ariaLabel: "삭제 확인" },
      note("", `선택한 재료 ${pendingDelete.length}개를 지울까요?`),
      el("div", { className: "row" },
        button("삭제하기", confirmDelete, "primary", { dataset: { confirmDelete: "" } }),
        button("취소", () => {
          pendingDelete = null;
          renderIngredients();
        }))),
  ].filter(Boolean);
}

function renderIngredients() {
  for (const id of [...selectedIngredients]) {
    if (!state.ingredients.some((item) => item.id === id)) selectedIngredients.delete(id);
  }
  const visible = currentTab === "review" ? "#review-table" : "#fridge-table";
  $("#fridge-table").replaceChildren(...(visible === "#fridge-table" ? inventory() : []));
  $("#review-table").replaceChildren(...(visible === "#review-table" ? inventory() : []));
  if (currentTab === "review" && !state.ingredients.length) $("#review-table").replaceChildren(note("sub", "재료가 없어요. 냉장고에서 추가해 주세요."));
  $("#confirm-ingredients").disabled = !state.ingredients.length || editingId !== null;
  renderFridgeStatus();
}

/** 재료 표는 그대로 두고 안내와 버튼만 다시 그려요. (입력 중에 포커스를 잃지 않게) */
function renderFridgeStatus() {
  const today = localDay();
  const urgent = soonest();
  const expired = state.ingredients.filter((item) => expiryStatus(item.expiry, today)?.level === "expired");
  const named = (items) => items.map((item) => (item.estimated ? `${item.name}(예상)` : item.name)).join(", ");
  $("#soon").textContent = urgent.length ? `먼저 써보세요 · ${named(urgent)}` : "";
  $("#soon").hidden = !urgent.length;
  const guessed = expired.filter((item) => item.estimated);
  const expiredNote = [
    expired.length > 0 && `기한이 지난 재료 ${expired.length}개는 식단에서 빼요.`,
    guessed.length > 0 && `${guessed.map((item) => item.name).join(", ")}은(는) 예상 기한이에요. 상태와 포장을 확인하고, 괜찮으면 날짜를 고치세요.`,
  ].filter(Boolean).join(" ");
  $("#expired-note").textContent = expiredNote;
  $("#expired-note").hidden = !expiredNote;
  renderQuickAdd();
  const total = state.ingredients.length;
  const empty = total === 0;
  $("#ingredient-count").textContent = `재료 ${total}개`;
  $("#ingredient-empty").hidden = !empty;
  $("#fridge-actions").hidden = empty;
  $("#clear-ingredients").hidden = empty;
  $("#recommend-form").hidden = !state.reviewed;
  $("#review-first").hidden = state.reviewed;
  $("#open-photo").className = empty ? "primary wide" : "wide";
  $("#suggested").replaceChildren(...[suggestionButton()].filter(Boolean));
  fillServings();
}

/** 이름들을 넣고 무엇이 들어갔는지 입력창 아래에 알려요. 넣지 못한 이름은 돌려줘요. */
function addIngredients(text) {
  const { names, duplicates, tooLong } = splitNames(text, state.ingredients);
  const room = Math.max(0, 100 - state.ingredients.length);
  const added = names.slice(0, room);
  const today = localDay();
  state.ingredients.push(...added.map((name) => makeIngredient(withExpiry({ name }, today))));
  if (added.length) {
    showMessage("");
    changed();
    renderFridge();
  }
  $("#add-status").textContent = [
    added.length && `넣었어요: ${added.join(", ")}.`,
    duplicates.length && `이미 있어요: ${duplicates.join(", ")}.`,
    names.length > room && "재료는 100개까지 가능해요.",
    tooLong.length && "이름은 40자까지예요.",
  ].filter(Boolean).join(" ");
  return [...names.slice(room), ...tooLong];
}

function renderQuickAdd() {
  $("#quick-add").replaceChildren(...QUICK.map((name) => {
    const owned = Boolean(findOwned(name, state.ingredients));
    return button(owned ? `✓ ${name}` : name, () => addIngredients(name), "", {
      disabled: owned, ariaLabel: owned ? `${name} 있음` : `${name} 추가`,
    });
  }));
}

function shareNotice(scope) {
  const others = share.members.filter((person) => !person.me);
  if (share.role !== "owner" || !share[scope] || !others.length) return "";
  return `공유 중 · ${others.map((person) => person.name).join(", ")}`;
}

/** 멤버는 내 것과 초대한 사람의 것을 바꿔 봐요. */
function viewSwitch(root, current, label, onChange) {
  const isMember = share.role === "member" && sharedView;
  root.hidden = !isMember;
  if (!isMember) return;
  root.replaceChildren(
    button(`내 ${label}`, () => onChange("mine"), "", { ariaPressed: String(current === "mine") }),
    button(`${sharedView.ownerName}님 ${label}`, () => onChange("shared"), "", { ariaPressed: String(current === "shared") }));
}

function renderFridge() {
  if (!(share.role === "member" && sharedView)) fridgeView = "mine";
  viewSwitch($("#fridge-switch"), fridgeView, "냉장고", (view) => {
    fridgeView = view;
    renderFridge();
  });
  const notice = shareNotice("fridge");
  $("#fridge-share-notice").textContent = notice;
  $("#fridge-share-notice").hidden = !notice;
  const shared = fridgeView === "shared";
  $("#fridge-mine").hidden = shared;
  $("#fridge-shared").hidden = !shared;
  document.querySelector('[data-panel="fridge"] h1').textContent = shared ? `${sharedView.ownerName}님 냉장고` : "내 냉장고";
  if (shared) {
    const items = (sharedView.ingredients ?? []).map((item, index) => ({ ...item, id: `shared-${index}` }));
    $("#fridge-shared").replaceChildren(...(sharedView.ingredients === null
      ? [note("sub", "냉장고 공유가 꺼져 있어요.")]
      : [
          note("sub", "읽기만 할 수 있어요. 바꾸려면 초대한 사람에게 부탁해 주세요."),
          el("h2", { textContent: `재료 ${items.length}개` }),
          items.length ? ingredientTable(items, { editable: false }) : note("sub", "재료가 없어요."),
        ]));
    return;
  }
  $("#today-request").value = state.conditions.notes ?? "";
  renderIngredients();
}

function confirmIngredients() {
  state.ingredients = state.ingredients.filter((i) => i.name.trim());
  if (state.ingredients.length === 0) {
    renderFridge();
    return showMessage("재료를 한 개 이상 추가해 주세요.");
  }
  if (state.ingredients.length > 100) return showMessage("재료는 100개까지 가능해요.");
  state.reviewed = true;
  save();
  showTab("fridge", "재료를 확인했어요. 이제 식단을 만들 수 있어요.");
}

/** 식단을 만들기 전에는 재료 확인을 건너뛸 수 없어요. */
function needsReview() {
  if (state.reviewed && state.ingredients.length > 0) return false;
  if (state.ingredients.length) showTab("review", "");
  else showTab("fridge");
  showMessage(state.ingredients.length
    ? "먼저 재료 목록을 확인하고 '재료 확인 완료'를 눌러 주세요."
    : "먼저 재료를 추가해 주세요.");
  return true;
}

// ---------- 3. 조건과 만들기 ----------

const form = $("#conditions-form");
const myForm = $("#my-form");

/** 기본 인원수: 나 + 공유 멤버 */
const defaultServings = () => Math.max(1, share.members?.length ?? 0);
const servingsValue = () => state.conditions.servings ?? defaultServings();

function fillServings() {
  const value = String(servingsValue());
  const hint = `기본 ${defaultServings()}인분 · 나와 공유 멤버 기준`;
  if (document.activeElement !== $("#servings")) $("#servings").value = value;
  $("#servings-hint").textContent = hint;
  $("#conditions-servings-hint").textContent = hint;
}

function fillConditions() {
  for (const key of ["maxMinutes", "days", "mealsPerDay", "notes"]) form.elements[key].value = state.conditions[key] ?? "";
  form.elements.servings.value = String(servingsValue());
  for (const key of ["allergies", "dislikes"]) myForm.elements[key].value = state.conditions[key] ?? "";
  $("#today-request").value = state.conditions.notes ?? "";
  fillServings();
  drawAllergyHints();
}

function drawAllergyHints(text = myForm.elements.allergies.value) {
  const hint = allergyNotice(text);
  $("#my-allergy-hint").textContent = hint;
  $("#my-allergy-hint").hidden = !hint;
}

const NUMBER_FIELDS = ["maxMinutes", "days", "mealsPerDay"];

/** 인원수: 기본값과 같으면 비워 둬요(멤버가 바뀌면 기본값을 따라가요). */
function editServings(value) {
  const number = Number(value);
  if (value === "" || !Number.isInteger(number) || number < 1 || number > 20) return;
  state.conditions = { ...state.conditions, servings: number === defaultServings() ? null : number };
  save();
}

/** 고친 칸 하나만 저장해요. 폼 전체를 읽으면 오래된 칸이 최신 값을 덮어써요. */
function editCondition({ target }) {
  const { name, value } = target;
  if (name === "servings") return editServings(value);
  const next = !NUMBER_FIELDS.includes(name) ? value : value === "" ? DEFAULT_CONDITIONS[name] : Number(value);
  state.conditions = { ...state.conditions, [name]: next };
  save();
}

function loadingInfo(conditions) {
  const line = (label, text) => el("p", { className: "line" }, el("span", { textContent: label }), el("strong", { textContent: text }));
  const first = soonest().map((item) => item.name);
  const request = (conditions.notes ?? "").trim();
  const servings = conditions.servings ?? servingsValue();
  return [
    line("인원", `${servings}인분`),
    (conditions.allergies ?? "").trim() && line("알레르기 제외", conditions.allergies.trim()),
    (conditions.dislikes ?? "").trim() && line("싫어하는 음식", conditions.dislikes.trim()),
    servings > 1 && share.members.length > 1 && note("sub", "공유 멤버의 알레르기·싫어하는 음식도 함께 적용해요."),
    first.length > 0 && line("먼저 사용", first.slice(0, 3).join(", ")),
    request && note("sub", `요청: ${request}`),
  ].filter(Boolean);
}

async function requestPlan(conditions, loadingText, extra, path = "/api/plan") {
  await flushDraft();
  return api(
    path,
    {
      startDate: localDay(),
      ingredients: state.ingredients.map(({ name, quantity, expiry, estimated }) => ({ name, quantity, expiry, estimated })),
      conditions,
      ...extra,
    },
    loadingText,
    loadingInfo(conditions),
  );
}

async function generate(event) {
  event.preventDefault();
  showMessage("");
  if (needsReview()) return;
  // AI 를 부르기 전에 물어요. 취소하면 식단도 AI 횟수도 그대로예요.
  if (state.plan?.days.some((day) => day.date >= localDay()) &&
      !confirm("기존 식단(직접 넣은 끼니 포함)이 새 식단으로 바뀌어요. 계속할까요?")) return;
  try {
    const conditions = { ...state.conditions, servings: servingsValue() };
    const plan = await requestPlan(conditions, "식단을 짜고 있어요");
    state.plan = replacePlan(state.plan, { ...plan, conditions: { allergies: conditions.allergies } });
    state.suggestion = null;
    state.checked = [];
    openedMeal = null;
    save();
    selectDay(localDay());
    planView = "mine";
    const count = plan.days.reduce((sum, day) => sum + day.meals.length, 0);
    showTab("plan", `${plan.days.length}일 식단을 만들었어요 · ${count}끼.`);
  } catch (error) {
    showMessage(error.message);
  }
}

/** 오늘 한 끼는 추천만 받아요. 식단과 장보기 체크는 그대로예요. */
async function generateToday(event) {
  event?.preventDefault();
  showMessage("");
  if (needsReview()) return;
  editServings($("#servings").value);
  try {
    const conditions = todayConditions({ ...state.conditions, servings: servingsValue() });
    const { suggestion } = await requestPlan(conditions, "오늘 한 끼를 고르고 있어요", { suggestion: true });
    state.suggestion = suggestion;
    choice = { date: "", slot: "" };
    if (offline) save();
    openSuggestion();
  } catch (error) {
    showMessage(error.message);
  }
}

// ---------- 오늘 한 끼 추천 ----------

const currentSuggestion = () => (state.suggestion?.date >= localDay() ? state.suggestion : null);

function openSuggestion() {
  openedMeal = { suggestion: true };
  mealServings = currentSuggestion()?.meal.servings ?? servingsValue();
  showTab("meal");
}

function suggestionButton() {
  const suggestion = currentSuggestion();
  return suggestion && button(`추천 보기 · ${suggestion.meal.name}`, openSuggestion, "wide");
}

/** 식단의 일부를 바꿔요. 새로 살 것이 된 항목은 예전 체크를 풀어요. */
function usePlan(plan, today) {
  const names = (value) => shoppingList(value, state.ingredients, today).map((item) => item.name);
  const before = new Set(names(state.plan));
  const added = new Set(names(plan).filter((item) => !before.has(item)));
  const { suggestion: _, ...rest } = plan ?? {};
  state.plan = plan?.days?.length ? rest : null;
  state.checked = state.checked.filter((item) => !added.has(item));
}

async function placeIntoPlan(submit) {
  submit.disabled = true;
  const id = accountId;
  const today = localDay();
  const { date, slot } = choice;
  const { allergies } = state.conditions;
  const servings = mealServings ?? servingsValue();
  try {
    let plan;
    if (offline) {
      plan = placeSuggestion(state.plan, state.suggestion, { date, slot, today, ingredients: state.ingredients, allergies, servings });
    } else {
      // 서버는 저장된 재료와 알레르기를 보고 넣어요.
      await flushDraft();
      if (pendingDraft) throw new Error("재료를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
      ({ plan } = await postJson("/api/plan/place", { id: state.suggestion.id, date, slot, today, allergies, servings }));
    }
    if (id !== accountId) return;
    const { name } = state.suggestion.meal;
    usePlan(plan, today);
    state.suggestion = null;
    openedMeal = null;
    choice = { date: "", slot: "" };
    save();
    selectDay(date);
    planView = "mine";
    showTab("plan", `${shortDay(date)} ${slot}에 '${name}' 넣었어요.`);
  } catch (error) {
    if ([401, 403].includes(error.status)) await refreshStatus();
    showMessage(error.message);
    submit.disabled = false;
  }
}

/** 날짜와 끼니를 고르기 전에는 아무것도 바뀌지 않아요. 메뉴가 있는 자리는 한 번 더 확인해요. */
function placeForm(suggestion) {
  const today = localDay();
  const options = placeOptions(state.plan, today);
  if (!options.some((option) => option.date === choice.date)) choice.date = today;
  if (!SLOTS.includes(choice.slot)) choice.slot = "저녁";
  const dates = el("select", { name: "date" }, ...options.map((option) => el("option", {
    value: option.date, textContent: [option.date === today && "오늘", shortDay(option.date)].filter(Boolean).join(" "),
  })));
  const slots = el("select", { name: "slot" }, ...SLOTS.map((slot) => el("option", { value: slot, textContent: slot })));
  dates.value = choice.date;
  slots.value = choice.slot;
  const replace = el("div");
  const blocked = allergiesChanged(suggestion, state.conditions.allergies);
  const submit = el("button", { type: "submit", className: "primary", textContent: "이 자리에 넣기", disabled: blocked });
  const update = () => {
    const current = options.find((option) => option.date === choice.date)?.meals.find((meal) => meal.slot === choice.slot)?.name;
    replace.replaceChildren(...(current ? [el("label", { className: "check" },
      el("input", { type: "checkbox", name: "replace", required: true }),
      `이 끼니의 기존 메뉴('${current}')를 바꾸기`)] : []));
  };
  dates.onchange = () => {
    choice.date = dates.value;
    update();
  };
  slots.onchange = () => {
    choice.slot = slots.value;
    update();
  };
  update();
  const hasPlan = state.plan?.days.some((day) => day.date >= today);
  return el("form", {
    className: "box",
    onsubmit: (event) => {
      event.preventDefault();
      void placeIntoPlan(submit);
    },
  },
  el("h3", { textContent: "식단에 넣기" }),
  note("sub", hasPlan ? "고른 자리의 메뉴만 바뀌어요. 넣기 전에는 지금 식단이 그대로예요." : "앞으로의 식단이 없어요. 고른 자리의 이 한 끼로 식단을 시작해요."),
  el("div", { className: "fields" }, el("label", {}, "날짜", dates), el("label", {}, "끼니", slots)),
  replace,
  blocked && note("message", "알레르기 설정이 바뀌어 넣을 수 없어요. 다시 추천받아 주세요."),
  el("div", { className: "row" }, submit, button("취소", () => {
    placing = false;
    renderMeal();
  })));
}

// ---------- 4. 식단 ----------

const KCAL_NOTE = "칼로리와 탄수화물·단백질·지방은 AI가 추정한 1인분 값이라 실제와 다를 수 있어요.";

/** 알레르기 경고는 식단과 메뉴 화면의 맨 위에 둬요. */
function allergyWarnings(plan, kind = "식단") {
  const allergies = plan?.conditions?.allergies?.trim();
  return [
    allergies && note("warning", `알레르기(${allergies}) 제외로 만든 ${kind}이에요. AI는 틀릴 수 있으니 재료와 가공식품 성분표를 꼭 직접 확인하세요.`),
    allergiesChanged(plan, state.conditions.allergies) &&
      note("message", `알레르기 설정이 바뀌었어요. 이 ${kind}에는 반영되지 않았으니 새로 만들어 주세요.`),
  ];
}

const shortDay = (day) => formatDay(day, "").replace(/^\d+월 /, "");
const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
const CALENDAR_MODES = { month: "월간", week: "주간", day: "일간" };
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const dayLabel = (date) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;

function selectDay(date) {
  selectedDay = date;
  visibleMonth = date.slice(0, 8) + "01";
}

function monthAt(delta) {
  const [year, month] = visibleMonth.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return date.toISOString().slice(0, 10);
}

const planSource = () => (planView === "shared" ? sharedView?.mealPlan : state.plan);
const mealsOn = (plan, date) => plan?.days.find((day) => day.date === date)?.meals ?? [];

function nutritionCard(meal) {
  const ratios = macroRatios(meal.nutrition);
  if (!kcalText(meal.kcal) && !ratios) return note("sub", "영양 정보가 없어요.");
  const labels = ["탄수화물", "단백질", "지방"];
  return el("div", { className: "nutrition" },
    kcalText(meal.kcal) && el("p", {}, el("strong", { textContent: `${meal.kcal.toLocaleString("ko-KR")} kcal` }), " ", el("span", { className: "sub", textContent: "1인분 · AI 추정" })),
    ratios && el("dl", { ariaLabel: "탄수화물, 단백질, 지방의 양과 열량 비율" },
      ...labels.map((label, index) => el("div", {},
        el("dt", { textContent: label }),
        el("dd", {}, `${ratios.grams[index]} g `, el("small", { textContent: `· ${ratios.percent[index]}%` }))))));
}

async function moveMealTo(fromDate, slot, toDate) {
  const plan = state.plan;
  const meal = mealAt(plan, fromDate, slot);
  if (!meal || fromDate === toDate) return;
  if (mealAt(plan, toDate, slot)) return showMessage(`${dayLabel(toDate)} ${slot}에 이미 메뉴가 있어요. 다른 날짜를 골라 주세요.`);
  const today = localDay();
  try {
    let next;
    if (offline) next = moveMeal(plan, { fromDate, slot, toDate, today, ingredients: state.ingredients });
    else ({ plan: next } = await postJson("/api/plan/move", { fromDate, slot, toDate, today, name: meal.name }));
    usePlan(next, today);
    if (offline) save();
    moveEditor = null;
    selectDay(toDate);
    renderPlan();
    showMessage(`'${meal.name}'을(를) ${dayLabel(toDate)} ${slot}(으)로 옮겼어요.`, "info");
    document.querySelector(`[data-day="${toDate}"]`)?.focus?.();
  } catch (error) {
    if ([401, 403, 409].includes(error.status)) void refreshStatus();
    showMessage(error.message);
  }
}

function moveControl(date, meal) {
  const key = `${date} ${meal.slot}`;
  if (moveEditor !== key) {
    return button("날짜 옮기기", () => {
      moveEditor = key;
      renderPlan();
      document.querySelector('[name="newDate"]')?.focus?.();
    });
  }
  const input = el("input", { name: "newDate", type: "date", required: true, value: date, min: localDay() });
  return el("form", {
    className: "box",
    onsubmit: (event) => {
      event.preventDefault();
      void moveMealTo(date, meal.slot, input.value);
    },
  },
  el("label", {}, `옮길 날짜 (${meal.slot} 유지)`, input),
  el("div", { className: "row" }, el("button", { type: "submit", className: "primary", textContent: "이동" }), button("취소", () => {
    moveEditor = null;
    renderPlan();
  })));
}

function dailyMeals(plan, date, mine) {
  const meals = mealsOn(plan, date);
  const total = plannedKcal(meals);
  const today = localDay();
  return el("div", { className: "box", ariaLive: "polite" },
    el("h2", { textContent: `${dayLabel(date)} (${DAY_NAMES[weekdayOf(date)]})${date === today ? " · 오늘" : ""}` }),
    total && el("div", { className: "daily-calories" },
      el("span", { textContent: "하루 예정 칼로리 · 1인 기준" }),
      el("strong", { textContent: `${total.total.toLocaleString("ko-KR")} kcal` }),
      total.known < total.all && el("span", { className: "sub", textContent: `칼로리가 있는 ${total.known}끼 합계` })),
    ...(meals.length ? meals.map((meal) => el("div", { className: "nutrition-meal" },
      el("div", { className: "top" },
        el("span", { className: "sub", textContent: meal.slot }),
        meal.servings && el("span", { className: "sub", textContent: `${meal.servings}인분 준비` })),
      el("h3", { className: "dish-title", textContent: meal.name }),
      nutritionCard(meal),
      meal.warnings?.length > 0 && note("sub", `주의 · ${meal.warnings.join(" ")}`),
      el("div", { className: "row" },
        button("메뉴 보기", () => {
          openedMeal = mine ? { date, slot: meal.slot } : { shared: true, date, slot: meal.slot };
          mealServings = meal.servings ?? 1;
          showTab("meal");
        }),
        mine && date >= today && moveControl(date, meal)))) : [note("sub", "예정된 식단이 없어요.")]),
    meals.some((meal) => kcalText(meal.kcal) || meal.nutrition) && note("sub", KCAL_NOTE));
}

function calendarGrid(plan, mine) {
  const [year, month] = visibleMonth.split("-").map(Number);
  const weekStart = shiftDay(selectedDay, -weekdayOf(selectedDay));
  const monthMode = calendarMode === "month";
  const weekMode = calendarMode === "week";
  if (!monthMode && !weekMode) return null;
  const dates = monthMode
    ? Array.from({ length: new Date(Date.UTC(year, month, 0)).getUTCDate() }, (_, index) => shiftDay(visibleMonth, index))
    : Array.from({ length: 7 }, (_, index) => shiftDay(weekStart, index));
  const today = localDay();
  const cells = dates.map((date) => {
    const meals = mealsOn(plan, date);
    const summary = weekMode
      ? meals.map((meal) => el("small", {
          className: "week-meal",
          ...(mine && date >= today && { dataset: { mealDate: date, mealSlot: meal.slot }, onpointerdown: startDrag }),
        }, el("b", { textContent: meal.slot }), meal.name))
      : meals.length ? [el("small", { textContent: `${meals.length}끼` })] : [];
    return el("button", {
      type: "button", dataset: { day: date },
      ariaLabel: `${dayLabel(date)}${meals.length ? ` · ${meals.length}끼` : " · 식단 없음"}`,
      ariaPressed: String(date === selectedDay),
      ...(date === today && { ariaCurrent: "date" }),
      onclick: (event) => {
        if (ignoreClick) {
          event.preventDefault?.();
          return;
        }
        moveEditor = null;
        selectDay(date);
        renderPlan();
        document.querySelector(`[data-day="${date}"]`)?.focus?.();
      },
    }, el("span", { textContent: String(Number(date.slice(8))) }), ...summary);
  });
  const padding = monthMode ? Array.from({ length: weekdayOf(visibleMonth) }, () => el("span", { ariaHidden: "true" })) : [];
  return el("div", { className: `calendar${weekMode ? " week-calendar" : ""}`, role: "group", ariaLabel: `${CALENDAR_MODES[calendarMode]} 식단` },
    ...DAY_NAMES.map((day) => el("span", { className: "dow", textContent: day })), ...padding, ...cells);
}

function changePeriod(delta) {
  if (calendarMode === "month") {
    visibleMonth = monthAt(delta);
    const [year, month] = visibleMonth.split("-").map(Number);
    const day = Math.min(Number(selectedDay.slice(8)), new Date(Date.UTC(year, month, 0)).getUTCDate());
    selectedDay = shiftDay(visibleMonth, day - 1);
  } else {
    selectDay(shiftDay(selectedDay, delta * (calendarMode === "week" ? 7 : 1)));
  }
  moveEditor = null;
  renderPlan();
}

function renderPlan() {
  const root = $("#plan");
  if (!(share.role === "member" && sharedView)) planView = "mine";
  viewSwitch($("#plan-switch"), planView, "식단", (view) => {
    planView = view;
    renderPlan();
  });
  const notice = shareNotice("plan");
  $("#plan-share-notice").textContent = notice;
  $("#plan-share-notice").hidden = !notice;
  const mine = planView === "mine";
  document.querySelector('[data-panel="plan"] h1').textContent = mine ? "식단" : `${sharedView.ownerName}님 식단`;
  if (!mine && !sharedView.plan) {
    root.replaceChildren(note("sub", "식단 공유가 꺼져 있어요."));
    return;
  }
  const plan = planSource();
  const today = localDay();
  const shopping = mine ? shoppingList(plan, state.ingredients, today) : [];
  const weekStart = shiftDay(selectedDay, -weekdayOf(selectedDay));
  const [year, month] = visibleMonth.split("-").map(Number);
  const period = calendarMode === "month" ? `${year}년 ${month}월`
    : calendarMode === "week" ? `${dayLabel(weekStart)} ~ ${dayLabel(shiftDay(weekStart, 6))}`
    : `${dayLabel(selectedDay)} (${DAY_NAMES[weekdayOf(selectedDay)]})`;
  const unit = { month: "달", week: "주", day: "날" }[calendarMode];
  const { expired = [], allergens = [] } = plan?.excluded ?? {};
  const extra = [
    allergens.length > 0 && note("", `알레르기 때문에 제외한 재료: ${allergens.join(", ")}`),
    expired.length > 0 && note("", `유통기한이 지나 제외한 재료: ${expired.join(", ")}`),
    plan?.notes && note("", plan.notes),
  ].filter(Boolean);
  root.replaceChildren(...[
    mine && shopping.length > 0 && button(`장보기 ${shopping.length}개 보기`, () => showTab("shopping"), "wide"),
    !mine && note("sub", "읽기만 할 수 있어요. 채팅에서 '함께 먹을 메뉴로 정하기'로 한 칸씩 바꿀 수 있어요."),
    ...(plan?.days.length ? allergyWarnings(plan) : []),
    mine && plan?.days.length > 0 && plan.days.at(-1).date < today && note("warning", "앞으로의 식단이 없어요. 새로 만들어 주세요."),
    el("div", { className: "view-options", role: "group", ariaLabel: "식단 보기" },
      ...Object.entries(CALENDAR_MODES).map(([mode, label]) => button(label, () => {
        calendarMode = mode;
        visibleMonth = selectedDay.slice(0, 8) + "01";
        moveEditor = null;
        renderPlan();
      }, "", { ariaPressed: String(mode === calendarMode) }))),
    el("div", { className: "period" },
      button(calendarMode === "day" ? "‹ 전날" : `‹ 이전 ${unit}`, () => changePeriod(-1)),
      el("h2", { textContent: period }),
      button(calendarMode === "day" ? "다음날 ›" : `다음 ${unit} ›`, () => changePeriod(1))),
    calendarGrid(plan, mine),
    mine && calendarMode === "week" && plan?.days.length > 0 && note("sub", "메뉴를 다른 날짜로 끌어 옮길 수 있어요. 같은 끼니로 옮겨져요."),
    el("div", {}, button("오늘", () => {
      selectDay(today);
      moveEditor = null;
      renderPlan();
    })),
    dailyMeals(plan, selectedDay, mine),
    !plan?.days.length && note("sub", mine ? "아직 만든 식단이 없어요." : "공유된 식단이 없어요."),
    extra.length > 0 && el("details", { className: "box" }, el("summary", { textContent: "제외한 재료·참고" }), ...extra),
    mine && button(plan?.days.length ? "새 식단 만들기" : "AI 식단 만들기", () => {
      if (!needsReview()) showTab("conditions");
    }, plan?.days.length ? "wide" : "primary wide"),
  ].filter(Boolean));
}

// 주간 달력에서 메뉴 끌어 옮기기 (마우스와 터치 모두 포인터 이벤트로)
let gesture = null;
let ignoreClick = false;

function startDrag(event) {
  if (event.button !== 0 || planView !== "mine") return;
  const item = event.currentTarget;
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, date: item.dataset.mealDate, slot: item.dataset.mealSlot, item };
}

const dropTarget = (event) => document.elementFromPoint?.(event.clientX, event.clientY)?.closest?.(".week-calendar [data-day]");
const clearTarget = () => document.querySelector(".drop-target")?.classList.remove("drop-target");

document.addEventListener("pointermove", (event) => {
  if (!gesture || gesture.id !== event.pointerId) return;
  if (!gesture.active && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 7) return;
  gesture.active = true;
  gesture.item.classList.add("meal-dragging");
  clearTarget();
  dropTarget(event)?.classList.add("drop-target");
});

function endDrag(event, cancelled = false) {
  if (!gesture || gesture.id !== event.pointerId) return;
  const current = gesture;
  gesture = null;
  if (!current.active) return;
  current.item.classList.remove("meal-dragging");
  clearTarget();
  const target = cancelled ? null : dropTarget(event);
  ignoreClick = true;
  setTimeout(() => { ignoreClick = false; }, 0);
  if (target) void moveMealTo(current.date, current.slot, target.dataset.day);
}
document.addEventListener("pointerup", (event) => endDrag(event));
document.addEventListener("pointercancel", (event) => endDrag(event, true));

// ---------- 5. 메뉴 상세 ----------

function deleteOwned(item, meal, past) {
  removed.push(item);
  state.ingredients = state.ingredients.filter((i) => i !== item);
  state.reviewed = state.reviewed && state.ingredients.length > 0;
  save();
  renderMeal();
  showMessage(deletedMessage(item.name, meal, state.ingredients, past), "info");
}

function markOwned(name) {
  const existing = findOwned(name, state.ingredients);
  if (existing) return showMessage("이미 냉장고에 있어요. 포장을 확인하고 기한을 고쳐 주세요.", "info");
  if (state.ingredients.length >= 100) return showMessage("재료는 100개까지 가능해요.");
  const previous = removed.filter((item) => findOwned(name, [item]));
  removed = removed.filter((item) => !previous.includes(item));
  state.ingredients.push(...(previous.length ? previous : [makeIngredient({ name: name.slice(0, 40) })]));
  state.reviewed = false;
  save();
  renderMeal();
  showMessage(`'${name}'을(를) 냉장고에 담았어요.`, "info");
}

/** '요리했어요': 재료 / 남은 양 / 다 썼어요. 남은 양은 레시피 기준으로 미리 채우고, 빈칸은 그대로 둬요. */
function cleanupForm(items, meal, servings) {
  const rows = items.map((item) => {
    const amount = amountFor(meal, item.name);
    const left = el("input", {
      name: `remaining-${item.id}`, maxLength: 30, ariaLabel: `${item.name} 남은 양`,
      value: remainingAmount(item.quantity, amount, servings), placeholder: "입력",
    });
    const used = el("input", {
      type: "checkbox", name: "used", value: item.id, ariaLabel: `${item.name} 다 씀`,
      onchange: (event) => { left.disabled = event.target.checked; },
    });
    return { item, left, used, row: el("tr", {},
      el("th", { scope: "row" }, item.name,
        el("small", { textContent: `보유 ${item.quantity || "미입력"}${amount ? ` · 사용 ${scaledAmount(amount, servings)}` : ""}` })),
      el("td", {}, left),
      el("td", {}, el("label", { className: "check" }, used))) };
  });
  return el("form", {
    className: "box", id: "cooked",
    onsubmit: (event) => {
      event.preventDefault();
      const remaining = Object.fromEntries(rows.map(({ item, left }) => [item.id, left.disabled ? "" : left.value]));
      const used = rows.filter(({ used: box }) => box.checked).map(({ item }) => item.id);
      const result = applyCooking(state.ingredients, { remaining, used });
      removed.push(...state.ingredients.filter((item) => used.includes(item.id)));
      state.ingredients = result.ingredients;
      if (result.updated || result.removed) state.reviewed = state.reviewed && state.ingredients.length > 0 && !result.updated;
      save();
      cooking = false;
      showTab("fridge", result.updated || result.removed
        ? `냉장고에 반영했어요 · 수량 ${result.updated}개 수정 · 다 쓴 재료 ${result.removed}개 삭제`
        : "변경한 재료가 없어요.");
    },
  },
  el("h3", { textContent: "남은 재료를 정리해요" }),
  note("sub", "레시피 기준 남은 양을 미리 채웠어요. 실제로 남은 양을 확인하고 고쳐 주세요. 빈칸은 기존 수량을 그대로 둬요."),
  el("table", { className: "cleanup", ariaLabel: "남은 재료" },
    el("colgroup", {}, el("col"), el("col"), el("col", { className: "used" })),
    el("thead", {}, el("tr", {}, ...["재료", "남은 양", "다 썼어요"].map((text) => el("th", { scope: "col", textContent: text })))),
    el("tbody", {}, ...rows.map(({ row }) => row))),
  el("div", { className: "row" },
    el("button", { type: "submit", className: "primary", textContent: "정리하기" }),
    button("취소", () => {
      cooking = false;
      renderMeal();
    })));
}

/** 한 끼만 다시 받아요. 실패하면 지금 메뉴를 그대로 둬요. */
async function swapMeal(date, { slot, name }) {
  showMessage("");
  if (needsReview()) return;
  const id = accountId;
  const today = localDay();
  try {
    const conditions = { ...state.conditions, days: 1, mealsPerDay: 1 };
    const result = await requestPlan(conditions, "다른 메뉴를 고르고 있어요", { date, slot, current: name }, "/api/plan/swap");
    if (id !== accountId) return;
    // 로그인 없는 모의 모드에는 서버에 저장한 식단이 없어서 여기서 바꿔요.
    usePlan(offline ? replaceMeal(state.plan, { date, slot, today, ...result }) : result.plan, today);
    save();
    cooking = false;
    renderMeal();
    showMessage(`'${name}' 대신 '${mealAt(state.plan, date, slot).name}'(으)로 바꿨어요.`, "info");
  } catch (error) {
    showMessage(`${error.message} 기존 메뉴는 그대로예요.`);
  }
}

/** 메뉴 화면의 부족한 재료 한 줄: 담기, 상품 찾기(장보기와 같은 쿠팡 조회·조건), 쿠팡 검색 링크 */
function missingItem(name, meal, servings, listed) {
  const amount = amountFor(meal, name);
  const result = el("div", { className: "product", ariaLive: "polite" });
  const draw = () => {
    const found = lookups.get(lookupKey(name));
    const [product, price, stock] = productCells(name, found);
    // 조회 전에는 쿠팡 검색 링크만, 조회한 상품은 가격·재고도 보여줘요.
    result.replaceChildren(...(found ? product : product.slice(1)),
      ...(found?.product ? [el("small", { className: "sub", textContent: `${price} · ${stock}` })] : []));
  };
  draw();
  return el("div", { className: "missing-item" },
    el("div", { className: "top" },
      el("span", {}, el("strong", { textContent: name }), amount && el("small", { className: "sub", textContent: ` 사용 ${scaledAmount(amount, servings)}` })),
      el("span", { className: "sub", textContent: listed ? "장보기에 담김" : "" })),
    el("div", { className: "row" },
      button("냉장고에 담기", () => markOwned(name)),
      button(lookups.has(lookupKey(name)) ? "다시 보기" : "상품 찾기 · 1건", async (event) => {
        const target = event?.currentTarget;
        if (target) target.disabled = true;
        await lookupProducts([name]);
        draw();
        if (target) target.disabled = false;
      })),
    result);
}

function readOnlyMeal(meal, { back, label }) {
  const servings = meal.servings ?? 1;
  const names = [...new Set([...(meal.usedIngredients ?? []), ...(meal.missingIngredients ?? [])])];
  $("#meal-back").dataset.go = back;
  $("#meal-back").textContent = label;
  $("#meal").replaceChildren(...[
    el("h1", { tabIndex: -1, textContent: meal.name }),
    note("sub", [meal.slot, meal.cookMinutes && `${meal.cookMinutes}분`, `${servings}인분`, kcalText(meal.kcal) && `1인분 ${kcalText(meal.kcal)}`].filter(Boolean).join(" · ")),
    meal.allergies && note("warning", `알레르기(${meal.allergies}) 제외로 만든 메뉴예요. AI는 틀릴 수 있으니 재료와 성분표를 꼭 직접 확인하세요.`),
    nutritionCard(meal),
    el("div", { className: "box" },
      el("h2", { textContent: `재료 · ${names.length}개` }),
      ...names.map((name) => {
        const amount = amountFor(meal, name);
        return el("div", { className: "ingredient-line" }, el("span", { textContent: name }), amount && el("small", { textContent: scaledAmount(amount, servings) }));
      })),
    el("details", { className: "box", open: true },
      el("summary", {}, el("b", { textContent: "조리법" })),
      el("ol", {}, ...(meal.steps ?? []).map((step) => el("li", { textContent: step })))),
    note("sub", "읽기만 할 수 있어요."),
  ].filter(Boolean));
}

function renderMeal() {
  const root = $("#meal");
  const back = $("#meal-back");
  if (openedMeal?.chat) return readOnlyMeal(openedMeal.chat.meal, { back: "chat", label: "← 채팅" });
  if (openedMeal?.shared) {
    const sharedMeal = mealAt(sharedView?.mealPlan, openedMeal.date, openedMeal.slot);
    if (sharedMeal) return readOnlyMeal({ ...sharedMeal, slot: `${shortDay(openedMeal.date)} ${sharedMeal.slot}` }, { back: "plan", label: "← 식단" });
  }
  const suggestion = openedMeal?.suggestion ? currentSuggestion() : null;
  const date = suggestion ? suggestion.date : openedMeal?.date;
  const meal = suggestion ? suggestion.meal : mealAt(state.plan, openedMeal?.date, openedMeal?.slot);
  back.dataset.go = suggestion ? "fridge" : "plan";
  back.textContent = suggestion ? "← 냉장고" : "← 식단";
  if (!meal) {
    root.replaceChildren(note("sub", "메뉴를 찾지 못했어요. 식단에서 다시 골라 주세요."));
    return;
  }
  const servings = mealServings ?? meal.servings ?? 1;
  const { have, missing } = mealIngredients(meal, state.ingredients);
  const past = date < localDay();
  // 같은 이름이 여러 개면 모두 보여줘요.
  const usable = state.ingredients.filter((item) => have.some((owned) => findOwned(owned.name, [item])));
  // 추천은 식단에 넣기 전까지 장보기에 담기지 않아요.
  const listed = !suggestion && !past;
  // 추천에서 넣은 끼니는 그 끼니에 적용한 알레르기를 따로 가져요.
  const applied = suggestion ?? (meal.allergies === undefined ? state.plan : { conditions: { allergies: meal.allergies } });
  const servingsInput = el("input", { name: "servings", type: "number", min: 1, max: 20, required: true, value: String(servings) });
  const together = share.members.length > 1;
  const kcal = kcalText(meal.kcal);
  root.replaceChildren(...[
    el("h1", { tabIndex: -1, textContent: meal.name }),
    el("form", {
      className: "row",
      onsubmit: (event) => {
        event.preventDefault();
        const value = Number(servingsInput.value);
        if (!Number.isInteger(value) || value < 1 || value > 20) return showMessage("인원은 1~20명으로 입력해 주세요.");
        mealServings = value;
        cooking = false;
        renderMeal();
        showMessage(`${value}인분 기준으로 재료 양을 바꿨어요.`, "info");
      },
    }, el("label", {}, "레시피 인원", servingsInput), el("button", { type: "submit", textContent: "재료 양 바꾸기" })),
    note("sub", [suggestion ? "오늘 한 끼 추천" : `${shortDay(date)} ${meal.slot}`, meal.cookMinutes && `${meal.cookMinutes}분`, `${servings}인분`, kcal && `1인분 ${kcal}`].filter(Boolean).join(" · ")),
    ...allergyWarnings(applied, suggestion ? "추천" : "식단"),
    ...(meal.warnings ?? []).map((text) => note("warning", text)),
    nutritionCard(meal),
    el("div", { className: "box" },
      el("h2", { textContent: `집에 있는 재료 · ${have.length}개` }),
      ...(have.length ? have.map((item) => {
        const amount = amountFor(meal, item.name);
        return el("div", { className: "ingredient-line" },
          el("span", {}, item.name, " ", el("small", { textContent: `${amount ? `사용 ${scaledAmount(amount, servings)} / ` : ""}보유 ${item.quantity || "미입력"}` })),
          button("삭제", () => deleteOwned(item, meal, !listed), "danger", { ariaLabel: `${item.name} 냉장고에서 삭제` }));
      }) : [note("", "없어요.")])),
    el("div", { className: "box" },
      el("h2", { textContent: `부족한 재료 · ${missing.length}개` }),
      ...(missing.length ? missing.map((name) => missingItem(name, meal, servings, listed)) : [note("", "지금 만들 수 있어요.")]),
      missing.length > 0 && note("sub", `검색 조건: ${SHOPPING_PREFERENCES[shoppingPreference()]} (장보기와 같아요)`)),
    note("sub", "삭제하면 냉장고 목록에서 지워져요. 집에 있는 재료는 '냉장고에 담기'를 누르세요. 물·소금·후추·설탕·식용유는 있다고 봐요."),
    el("details", { className: "box", open: true },
      el("summary", {}, el("b", { textContent: "조리법" })),
      el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step })))),
    (kcal || meal.nutrition) && note("sub", KCAL_NOTE),
    usable.length > 0 && !cooking && button("요리했어요", () => {
      cooking = true;
      renderMeal();
      document.querySelector('#cooked input[name^="remaining-"]')?.focus?.();
    }, "primary wide"),
    usable.length > 0 && cooking && cleanupForm(usable, meal, servings),
    together && !offline && button("채팅으로 공유", () => attachToChat(suggestion, date, meal, servings), "wide"),
    suggestion && !placing && button("식단에 넣기", () => {
      placing = true;
      renderMeal();
    }, "wide"),
    suggestion && placing && placeForm(suggestion),
    !suggestion && !past && button("다른 메뉴", () => swapMeal(date, meal), "wide"),
    !suggestion && !past && note("sub", "이 끼니만 새로 골라요. AI 1회 사용(알레르기 검사에 걸리면 1회 더). 바꾸면 지금 메뉴는 남지 않아요."),
  ].filter(Boolean));
}

// ---------- 6. 장보기 ----------

const currentShopping = () => shoppingList(state.plan, state.ingredients, localDay());
const shoppingPreference = () => (SHOPPING_PREFERENCES[state.shopping] ? state.shopping : "price");
const lookupKey = (name, preference = shoppingPreference()) => `${name}\n${preference}`;

/** 조회한 상품(또는 쿠팡 검색 링크), 가격, 재고 */
function productCells(name, found) {
  const search = el("a", { href: coupangSearchUrl(name, shoppingPreference()), target: "_blank", rel: "noopener noreferrer", textContent: "쿠팡에서 찾기 ↗" });
  if (!found) return [[el("span", { textContent: "—" }), el("div", { className: "product-link" }, search)], "—", "—"];
  if (found.error) return [[el("span", { textContent: found.error }), el("div", { className: "product-link" }, search)], "—", "—"];
  const { product, configured } = found;
  if (!product) {
    return [[el("span", { textContent: configured ? "맞는 상품이 없어요" : "상품 조회가 설정되지 않았어요" }), el("div", { className: "product-link" }, search)], "—", "—"];
  }
  return [
    [el("div", { className: "product-link" }, el("a", { href: product.url, target: "_blank", rel: "noopener noreferrer", textContent: `${product.name} ↗` }))],
    product.price === null ? "가격 확인 필요" : `${product.price.toLocaleString("ko-KR")}원`,
    product.inStock === true ? "재고 있음" : product.inStock === false ? "품절" : "확인 필요",
  ];
}

/** 아직 조회하지 않은 재료만 차례로 조회해요. 조건을 바꾸면 남은 조회는 멈춰요. */
async function lookupProducts(names) {
  const preference = shoppingPreference();
  const pending = names.filter((name) => !lookups.has(lookupKey(name, preference)));
  lookupRequest?.abort();
  const request = new AbortController();
  lookupRequest = request;
  for (const name of pending) {
    if (request.signal.aborted) break;
    try {
      const result = await postJson("/api/shopping/product", { name, preference }, request.signal);
      if (request.signal.aborted) break;
      lookups.set(lookupKey(name, preference), result);
    } catch (error) {
      if (request.signal.aborted) break;
      lookups.set(lookupKey(name, preference), { error: "상품 정보를 불러오지 못했어요" });
      if ([401, 403].includes(error.status)) void refreshStatus();
    }
    if (currentTab === "shopping") renderShopping();
  }
  if (lookupRequest === request) lookupRequest = null;
  return !request.signal.aborted;
}

function renderShopping() {
  const items = currentShopping();
  const empty = items.length === 0;
  $("#shopping-body").hidden = empty;
  $("#shopping-empty").hidden = !empty;
  $("#share-text").hidden = true;
  if (empty) return;
  const preference = shoppingPreference();
  $("#shopping-condition").value = preference;
  const pending = items.filter((item) => !state.checked.includes(item.name) && !lookups.has(lookupKey(item.name)));
  const lookup = $("#lookup-all");
  lookup.disabled = Boolean(lookupRequest) || pending.length === 0;
  lookup.textContent = lookupRequest ? "조회하는 중…" : pending.length ? `상품 찾기 · ${pending.length}건` : "상품 찾기";
  $("#lookup-note").textContent = lookupRequest ? "" : pending.length > 1
    ? `한 번 누르면 ${pending.length}건을 조회해요(조회마다 포인트가 차감돼요). 이미 조회한 재료는 다시 조회하지 않아요.`
    : pending.length === 0 ? "구매하지 않은 재료는 모두 이 조건으로 조회했어요." : "";
  $("#shopping-list").replaceChildren(...orderShopping(items, state.checked).map((item) => {
    const checked = state.checked.includes(item.name);
    const [product, price, stock] = productCells(item.name, lookups.get(lookupKey(item.name)));
    return el("tr", { className: checked ? "purchase-done" : "" },
      el("td", {}, el("input", {
        type: "checkbox", checked, ariaLabel: `${item.name} 구매 완료`,
        onchange: (event) => {
          state.checked = state.checked.filter((name) => name !== item.name);
          if (event.target.checked) state.checked.push(item.name);
          save();
          renderShopping();
          showMessage(event.target.checked ? `${item.name} 구매 완료. 목록 아래로 옮겼어요.` : `${item.name} 구매 완료를 취소했어요.`, "info");
          [...document.querySelectorAll("#shopping-list input")].find((box) => box.ariaLabel === `${item.name} 구매 완료`)?.focus?.();
        },
      })),
      el("th", { scope: "row" }, item.name, el("div", { className: "sub", textContent: `${item.count}끼` })),
      el("td", {}, ...product),
      el("td", { className: "product-price", textContent: price }),
      el("td", { textContent: stock }));
  }));
}

/** 아직 체크하지 않은 항목만 내보내요. */
function remainingText() {
  const left = currentShopping().filter((item) => !state.checked.includes(item.name));
  if (!left.length) {
    showMessage("모두 구매했어요. 보낼 항목이 없어요.", "info");
    return null;
  }
  return shareText(left);
}

async function copyList() {
  const text = remainingText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showMessage("장보기 목록을 복사했어요.", "info");
  } catch {
    // http 접속처럼 클립보드를 쓸 수 없는 환경
    $("#share-text").value = text;
    $("#share-text").hidden = false;
    $("#share-text").select?.();
    showMessage("자동으로 복사하지 못했어요. 아래 목록을 길게 눌러 복사해 주세요.", "info");
  }
}

async function shareList() {
  const text = remainingText();
  if (!text) return;
  if (!navigator.share) return copyList();
  try {
    await navigator.share({ text });
  } catch (error) {
    if (error.name !== "AbortError") await copyList();
  }
}

// ---------- 7. 채팅 ----------

const chatReady = () => !offline && share.role !== "none" && share.members.length > 1;

function startChat() {
  renderChat();
  stopChat();
  if (!chatReady()) return;
  void loadMessages();
  // 서버리스라 실시간 연결 대신, 화면이 보일 때만 몇 초마다 새 메시지를 확인해요.
  chatTimer = setInterval(() => {
    if (!document.hidden && currentTab === "chat") void loadMessages();
  }, CHAT_POLL_MS);
}

function stopChat() {
  clearInterval(chatTimer);
  chatTimer = null;
}

async function loadMessages() {
  try {
    const { messages } = await requestJson("/api/share/messages", { headers: accountHeaders() });
    chat.messages = messages;
    chat.loaded = true;
    // 고르는 중에는 다시 그리지 않아요. (입력이 지워지지 않게)
    if (chat.choosing === null && currentTab === "chat") renderMessages();
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      stopChat();
      await refreshShare();
      if (currentTab === "chat") renderChat();
    }
  }
}

function attachToChat(suggestion, date, meal, servings) {
  chat.attachment = suggestion
    ? { source: "suggestion", id: suggestion.id, servings, name: meal.name, cookMinutes: meal.cookMinutes }
    : { source: "plan", date, slot: meal.slot, servings: meal.servings ?? servings, name: meal.name, cookMinutes: meal.cookMinutes };
  if (!chat.draft.trim()) chat.draft = "이거 먹고 싶어요!";
  showTab("chat", "메뉴를 첨부했어요. 내용을 확인하고 보내 주세요.");
  document.querySelector('[name="message"]')?.focus?.();
}

function mealInfo(meal) {
  return [meal.servings && `${meal.servings}인분`, meal.cookMinutes && `${meal.cookMinutes}분`, kcalText(meal.kcal) && `1인분 ${kcalText(meal.kcal)}`].filter(Boolean).join(" · ");
}

function chooseForm(message) {
  const today = localDay();
  const dates = el("select", { name: "date" }, ...Array.from({ length: PLACE_DAYS }, (_, i) => {
    const date = shiftDay(today, i);
    return el("option", { value: date, textContent: `${i === 0 ? "오늘 " : ""}${shortDay(date)}` });
  }));
  const slots = el("select", { name: "slot" }, ...SLOTS.map((slot) => el("option", { value: slot, textContent: slot })));
  slots.value = "저녁";
  const submit = el("button", { type: "submit", className: "primary", textContent: "메뉴 확정" });
  return el("form", {
    className: "box",
    onsubmit: async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await postJson(`/api/share/messages/${message.id}/choose`, { date: dates.value, slot: slots.value, today });
        chosen.set(message.id, `${dayLabel(dates.value)} ${slots.value}`);
        chat.choosing = null;
        selectDay(dates.value);
        await refreshPlanAfterChoose();
        renderMessages();
        showMessage(`${dayLabel(dates.value)} ${slots.value}에 '${message.meal.name}'을(를) 넣었어요.`, "info");
      } catch (error) {
        showMessage(error.message);
        submit.disabled = false;
      }
    },
  },
  el("div", { className: "fields" }, el("label", {}, "날짜", dates), el("label", {}, "끼니", slots)),
  note("sub", "같은 날짜와 끼니에 메뉴가 있으면 바뀌어요. 모든 멤버의 알레르기·싫어하는 음식을 확인해요."),
  el("div", { className: "row" }, submit, button("취소", () => {
    chat.choosing = null;
    renderMessages();
  })));
}

/** 정한 메뉴가 들어간 식단을 다시 읽어요. (초대한 사람은 내 식단, 멤버는 공유 식단) */
async function refreshPlanAfterChoose() {
  if (share.role === "owner") {
    const saved = parseState(JSON.stringify(await requestJson("/api/state", { headers: accountHeaders() })));
    usePlan(saved.plan, localDay());
  } else {
    await refreshShare();
  }
}

function mealCard(meal, message) {
  const canChoose = message && (share.role === "owner" || share.plan);
  return el("div", { className: "meal-attachment" },
    el("b", { textContent: meal.name }),
    note("sub", mealInfo(meal)),
    message && chosen.has(message.id) && note("sub", `함께 먹을 메뉴 · ${chosen.get(message.id)}`),
    message && el("div", { className: "row" },
      button("메뉴 보기", () => {
        openedMeal = { chat: message };
        showTab("meal");
      }),
      button(`좋아요 ${message.likes}`, async () => {
        try {
          await postJson(`/api/share/messages/${message.id}/like`, { liked: !message.liked });
          await loadMessages();
          renderMessages();
          document.querySelector(`[data-like="${message.id}"]`)?.focus?.();
        } catch (error) {
          showMessage(error.message);
        }
      }, "", { ariaPressed: String(message.liked), dataset: { like: message.id } }),
      canChoose && button("함께 먹을 메뉴로 정하기", () => {
        chat.choosing = message.id;
        renderMessages();
        document.querySelector(".meal-attachment form select")?.focus?.();
      })),
    message && chat.choosing === message.id && chooseForm(message));
}

function renderMessages() {
  const list = $("#chat-messages");
  if (!list) return;
  list.replaceChildren(...(chat.messages.length ? chat.messages.map((message) => el("div", { className: `chat-message${message.mine ? " mine" : ""}` },
    el("b", { textContent: message.mine ? `${message.author} (나)` : message.author }),
    message.body && el("p", { className: "chat-body", textContent: message.body }),
    message.meal && mealCard(message.meal, message))) : [note("sub", chat.loaded ? "아직 메시지가 없어요." : "메시지를 불러오고 있어요.")]));
}

function renderChat() {
  const root = $("#chat");
  if (offline) return root.replaceChildren(note("sub", "채팅은 로그인해서 쓸 수 있어요."));
  if (!chatReady()) {
    return root.replaceChildren(el("div", { className: "box" },
      note("", "함께 채팅할 멤버가 없어요."),
      share.role !== "member" && button("마이에서 멤버 초대", () => showTab("my"), "primary")));
  }
  const input = el("input", {
    name: "message", maxLength: 300, required: !chat.attachment, value: chat.draft, ariaLabel: "보낼 메시지",
    placeholder: "예: 내일 저녁은 된장찌개 어때요?", autocomplete: "off",
    oninput: (event) => { chat.draft = event.target.value; },
  });
  const send = el("button", { type: "submit", className: "primary", textContent: "보내기" });
  root.replaceChildren(
    note("sub", `참여 멤버 · ${share.members.map((person) => (person.me ? `${person.name}(나)` : person.name)).join(", ")}`),
    el("div", { className: "box" },
      el("h2", { textContent: "뭐 먹고 싶어요?" }),
      el("div", { id: "chat-messages", ariaLabel: "식단 채팅", ariaLive: "polite" }),
      el("form", {
        onsubmit: async (event) => {
          event.preventDefault();
          const text = input.value.trim();
          if (!text && !chat.attachment) return;
          send.disabled = true;
          try {
            const meal = chat.attachment && {
              source: chat.attachment.source, today: localDay(),
              ...(chat.attachment.source === "suggestion"
                ? { id: chat.attachment.id, servings: chat.attachment.servings }
                : { date: chat.attachment.date, slot: chat.attachment.slot }),
            };
            await postJson("/api/share/messages", { text, ...(meal && { meal }) });
            chat.draft = "";
            chat.attachment = null;
            renderChat();
            await loadMessages();
            document.querySelector('[name="message"]')?.focus?.();
          } catch (error) {
            showMessage(error.message);
            send.disabled = false;
          }
        },
      },
      chat.attachment && el("div", { className: "chat-message" },
        note("sub", "공유할 메뉴"),
        mealCard({ name: chat.attachment.name, servings: chat.attachment.servings, cookMinutes: chat.attachment.cookMinutes }, null),
        button("첨부 빼기", () => {
          chat.attachment = null;
          renderChat();
          document.querySelector('[name="message"]')?.focus?.();
        })),
      el("div", { className: "row" }, input, send)),
      note("sub", "공유 그룹 멤버만 볼 수 있어요. 화면을 보고 있는 동안 몇 초마다 새 메시지를 확인해요.")));
  renderMessages();
}

// ---------- 8. 마이와 공유 ----------

function renderMy() {
  const { name, provider, ai } = account;
  $("#my-name").textContent = name ? `${name} 님` : offline ? "로그인 없는 예시 모드" : "";
  $("#my-provider").textContent = provider ? `${providerNames[provider]} 로그인` : "";
  let left = offline ? "제한 없음" : "-";
  let hint = "";
  if (ai) {
    if (!ai.enabled) left = "이용 중지";
    else if (ai.unlimited) left = "제한 없음";
    else left = `${ai.remaining} / ${ai.limit}회`;
    if (ai.shared) hint = "오늘 집밥노트 전체 이용 한도 때문에 남은 횟수가 줄었어요.";
    else if (!ai.unlimited && ai.enabled) hint = "한국 시간 자정에 초기화돼요.";
  }
  $("#my-ai").textContent = left;
  $("#my-ai-note").textContent = hint;
  $("#my-ai-note").hidden = !hint;

  let usage = "";
  if (ai && !ai.enabled) usage = "AI 이용이 중지되어 있어요.";
  else if (ai && !ai.unlimited) usage = `오늘 남은 AI 횟수 ${ai.remaining}회 · 만들 때 1회 사용 (알레르기 검사에 걸리면 1회 더)`;
  for (const node of document.querySelectorAll("[data-ai-hint]")) node.textContent = usage;

  const summary = (label, value) => `${label} · ${value?.trim() || "미입력"}`;
  $("#my-allergies-summary").textContent = summary("알레르기", state.conditions.allergies);
  $("#my-dislikes-summary").textContent = summary("싫어하는 음식", state.conditions.dislikes);
  $("#member-conditions").replaceChildren(...share.members.filter((person) => !person.me).map((person) => el("div", { className: "preference-summary" },
    el("b", { textContent: person.owner ? `${person.name} (초대한 사람)` : person.name }),
    note("", summary("알레르기", person.allergies)),
    note("", summary("싫어하는 음식", person.dislikes)))));
  renderShareSettings();
}

function toggleOwnConditions(open) {
  myForm.hidden = !open;
  $("#edit-own-conditions").setAttribute("aria-expanded", String(open));
  if (open) {
    for (const key of ["allergies", "dislikes"]) myForm.elements[key].value = state.conditions[key] ?? "";
    drawAllergyHints();
    myForm.elements.allergies.focus?.();
  } else $("#edit-own-conditions").focus?.();
}

const inviteTime = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });

async function shareAction(path, body, success) {
  try {
    const result = await postJson(path, body);
    await refreshShare();
    renderMy();
    if (success) showMessage(success, "info");
    return result;
  } catch (error) {
    if ([401, 403].includes(error.status)) void refreshStatus();
    showMessage(error.message);
    return null;
  }
}

function renderShareSettings() {
  const root = $("#share-settings");
  if (offline) return root.replaceChildren(el("h2", { textContent: "공유 설정" }), note("sub", "공유는 로그인해서 쓸 수 있어요."));
  const others = share.members.filter((person) => !person.me);
  if (share.role === "member") {
    return root.replaceChildren(
      el("h2", { textContent: "공유" }),
      note("", `${share.ownerName}님의 공유 그룹에 함께하고 있어요.`),
      note("sub", `냉장고 ${share.fridge ? "공유 중" : "공유 안 함"} · 식단 ${share.plan ? "공유 중" : "공유 안 함"} · 읽기만 할 수 있어요.`),
      note("sub", `멤버 · ${share.members.map((person) => person.name).join(", ")}`),
      button("그룹에서 나가기", async () => {
        if (!confirm(`${share.ownerName}님의 공유 그룹에서 나갈까요? 공유된 냉장고·식단과 채팅을 더 볼 수 없어요.`)) return;
        await shareAction("/api/share/leave", {}, "공유 그룹에서 나왔어요.");
        fridgeView = planView = "mine";
      }, "danger"));
  }
  const fridge = share.role === "owner" ? share.fridge : true;
  const plan = share.role === "owner" ? share.plan : true;
  const toggle = (scope, label, checked) => el("label", { className: "check" }, el("input", {
    type: "checkbox", checked,
    onchange: async (event) => {
      const next = { fridge, plan, [scope]: event.target.checked };
      await shareAction("/api/share/settings", next, `${label} 공유를 ${event.target.checked ? "켰어요" : "껐어요"}.`);
    },
  }), label);
  const invite = inviteLink
    ? [
        el("label", {}, "초대 링크", el("input", { readOnly: true, value: inviteLink.url, onfocus: (event) => event.target.select?.() })),
        el("div", { className: "row" },
          button("링크 복사", async () => {
            try {
              await navigator.clipboard.writeText(inviteLink.url);
              showMessage("초대 링크를 복사했어요. 함께할 사람에게 직접 보내 주세요.", "info");
            } catch {
              showMessage("자동으로 복사하지 못했어요. 링크 칸을 길게 눌러 복사해 주세요.", "info");
            }
          }, "primary"),
          button("초대 링크 취소", async () => {
            inviteLink = null;
            await shareAction("/api/share/invite/cancel", {}, "초대 링크를 취소했어요.");
          })),
        note("sub", `${inviteTime.format(new Date(inviteLink.expiresAt))}까지 한 번만 쓸 수 있어요. 받은 사람이 로그인한 뒤 수락해요. 링크는 지금만 보여요.`),
      ]
    : share.invite
      ? [
          note("sub", `쓰지 않은 초대 링크가 있어요(${inviteTime.format(new Date(share.invite.expiresAt))}까지). 링크는 만들 때만 보여요.`),
          el("div", { className: "row" },
            button("새 초대 링크 만들기", createInvite),
            button("초대 링크 취소", () => shareAction("/api/share/invite/cancel", {}, "초대 링크를 취소했어요."))),
        ]
      : [button("초대 링크 만들기", createInvite, "primary")];
  root.replaceChildren(
    el("h2", { textContent: "공유 설정" }),
    note("sub", "선택한 화면을 공유 멤버와 함께 봐요. 멤버는 읽기만 하고, 채팅에서 함께 먹을 메뉴를 정할 수 있어요."),
    el("div", { className: "row" }, toggle("fridge", "냉장고", fridge), toggle("plan", "식단", plan)),
    el("h3", { textContent: "공유 멤버" }),
    ...(others.length ? others.map((person) => el("div", { className: "member-row" },
      el("span", {}, el("strong", { textContent: person.name }), " ", el("small", { className: "sub", textContent: providerNames[person.provider] ?? "" })),
      button("공유 해제", async () => {
        if (!confirm(`${person.name}님과 공유를 해제할까요?`)) return;
        await shareAction(`/api/share/members/${person.id}/remove`, {}, "이 멤버와 공유를 해제했어요.");
      }))) : [note("sub", "아직 공유 멤버가 없어요.")]),
    ...invite);
}

async function createInvite() {
  const result = await shareAction("/api/share/invite", {}, "초대 링크를 만들었어요. 복사해서 함께할 사람에게 직접 보내 주세요.");
  if (result) {
    inviteLink = result;
    renderShareSettings();
  }
}

/** 공유 상태와, 멤버라면 초대한 사람의 냉장고·식단을 읽어요. */
async function refreshShare() {
  if (!accountId || offline) {
    share = { role: "none", members: [], invite: null };
    sharedView = null;
    return;
  }
  try {
    const data = await requestJson("/api/share", { headers: accountHeaders() });
    share = { role: "none", members: [], invite: null, ...data };
  } catch {
    return;
  }
  sharedView = null;
  if (share.role === "member") {
    try {
      sharedView = await requestJson("/api/share/view", { headers: accountHeaders() });
    } catch {
      // 초대한 사람을 지금 이용할 수 없어요.
    }
  }
  if (!sharedView) fridgeView = planView = "mine";
}

// ---------- 9. 초대 수락 ----------

async function renderJoin() {
  const root = $("#join");
  if (!joinToken) return root.replaceChildren(note("sub", "받은 초대가 없어요."));
  root.replaceChildren(note("sub", "초대를 확인하고 있어요."));
  try {
    joinPreview = await postJson("/api/share/invite/preview", { token: joinToken });
  } catch (error) {
    forgetInvite();
    root.replaceChildren(note("message", error.message), button("냉장고로 가기", () => showTab("fridge")));
    return;
  }
  const { ownerName, fridge, plan, memberCount } = joinPreview;
  const scope = [fridge && "냉장고", plan && "식단"].filter(Boolean).join("·");
  root.replaceChildren(
    el("div", { className: "box" },
      el("h2", { textContent: `${ownerName}님이 함께하자고 초대했어요` }),
      note("", scope ? `${ownerName}님의 ${scope}을(를) 읽기로 볼 수 있어요.` : `${ownerName}님이 아직 냉장고·식단 공유를 켜지 않았어요.`),
      note("sub", `지금 멤버 ${memberCount}명 · 수락하면 채팅으로 함께 먹을 메뉴를 정할 수 있어요.`),
      note("sub", "수락하면 내 이름, 알레르기·싫어하는 음식이 그룹 멤버에게 보여요. 내 냉장고와 식단은 공유되지 않아요. 한 번에 한 그룹만 함께할 수 있어요."),
      el("div", { className: "row" },
        button("수락하기", async (event) => {
          const target = event?.currentTarget;
          if (target) target.disabled = true;
          try {
            await postJson("/api/share/invite/accept", { token: joinToken });
            forgetInvite();
            await refreshShare();
            showTab("my", `${ownerName}님의 공유 그룹에 함께하게 됐어요.`);
          } catch (error) {
            showMessage(error.message);
            if (target) target.disabled = false;
          }
        }, "primary"),
        button("나중에", () => {
          forgetInvite();
          showTab("fridge");
        }))));
}

function rememberInvite() {
  if (location.pathname !== "/join") return;
  const token = location.hash.slice(1);
  if (token) {
    try { sessionStorage.setItem(INVITE_KEY, token); } catch { /* 저장소를 쓸 수 없어도 이 화면에서는 받아요 */ }
    joinToken = token;
  }
  history.replaceState(null, "", "/");
}

function forgetInvite() {
  joinToken = null;
  joinPreview = null;
  try { sessionStorage.removeItem(INVITE_KEY); } catch { /* 무시 */ }
}

/** AI 를 쓴 뒤 남은 횟수만 다시 읽어요. 실패해도 화면은 그대로 둬요. */
async function refreshUsage() {
  if (!accountId) return;
  try {
    const status = await requestJson("/api/status");
    if (status.accountId !== accountId) return;
    account.ai = status.ai;
    renderMy();
  } catch {
    // 다음 상태 확인 때 갱신돼요.
  }
}

// ---------- 예시 식단 (AI 호출 없음) ----------

function renderSample() {
  $("#sample").replaceChildren(
    note("sub", "예시 · 실제 AI 결과가 아니라 미리 만든 예시예요."),
    ...SAMPLE_PLAN.days.flatMap((day, index) => [
      el("h2", { className: "label", textContent: `${index === 0 ? "첫째" : "둘째"} 날 · ${kcalText(dayKcal(day))}` }),
      ...day.meals.map((meal) => el("details", { className: "box" },
        el("summary", {}, `${meal.slot} · `, el("strong", { textContent: meal.name }), ` · ${kcalText(meal.kcal)}`),
        note("sub", `${meal.cookMinutes}분 · 있는 재료: ${meal.usedIngredients.join(", ")}` +
          (meal.missingIngredients.length ? ` · 살 재료: ${meal.missingIngredients.join(", ")}` : "")),
        el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step }))))),
    ]),
    note("sub", KCAL_NOTE),
  );
}

// ---------- 화면 연결 ----------

$("#menu-toggle").onclick = () => setMenu($("#main-menu").hidden);
$("#main-menu").onkeydown = (event) => {
  if (event.key === "Escape") setMenu(false, true);
};
for (const item of document.querySelectorAll("[data-tab]")) {
  item.onclick = () => {
    setMenu(false);
    openedMeal = null;
    showTab(item.dataset.tab);
  };
}
for (const item of document.querySelectorAll("[data-go]")) {
  item.onclick = () => {
    if (item.dataset.go === "conditions" && needsReview()) return;
    showTab(item.dataset.go);
  };
}

for (const selector of ["#camera-input", "#file-input"]) {
  $(selector).onchange = async (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    await addFiles(files);
  };
}
$("#recognize").onclick = recognize;
$("#cancel").onclick = () => controller?.abort();

$("#add-form").onsubmit = (event) => {
  event.preventDefault();
  $("#add-name").value = addIngredients($("#add-name").value).join(", ");
};
$("#confirm-ingredients").onclick = confirmIngredients;
$("#clear-ingredients").onclick = () => askDelete(state.ingredients.map((item) => item.id));

form.oninput = editCondition;
form.onsubmit = generate;
$("#recommend-form").onsubmit = generateToday;
$("#servings").oninput = (event) => editServings(event.target.value);
$("#servings").onchange = () => fillServings();
// 조건 화면의 '추가 요청'과 같은 저장값이에요.
$("#today-request").oninput = (event) => {
  state.conditions = { ...state.conditions, notes: event.target.value };
  save();
};

$("#edit-own-conditions").onclick = () => toggleOwnConditions(myForm.hidden);
$("#cancel-own-conditions").onclick = () => toggleOwnConditions(false);
myForm.oninput = (event) => {
  if (event.target.name === "allergies") drawAllergyHints(event.target.value);
};
myForm.onsubmit = async (event) => {
  event.preventDefault();
  state.conditions = {
    ...state.conditions,
    allergies: myForm.elements.allergies.value,
    dislikes: myForm.elements.dislikes.value,
  };
  save();
  await flushDraft();
  toggleOwnConditions(false);
  renderMy();
  showMessage("식사 조건을 저장했어요. 다음 추천부터 적용돼요.", "info");
};

$("#shopping-condition").onchange = (event) => {
  lookupRequest?.abort();
  lookupRequest = null;
  state.shopping = event.target.value;
  save();
  renderShopping();
};
$("#lookup-all").onclick = async () => {
  const names = currentShopping().filter((item) => !state.checked.includes(item.name)).map((item) => item.name);
  const lookup = lookupProducts(names);
  renderShopping();
  const finished = await lookup;
  renderShopping();
  if (finished) showMessage("선택한 조건으로 조회했어요.", "info");
};
$("#share-list").onclick = shareList;
$("#copy-list").onclick = copyList;
$("#show-sample").onclick = () => {
  sampleOpen = !sampleOpen;
  $("#sample").hidden = !sampleOpen;
  $("#show-sample").textContent = sampleOpen ? "예시 접기" : "예시 식단 구경하기";
};
renderSample();

// ---------- 로그인 ----------

const statusLabels = { pending: "승인 대기", approved: "승인됨", rejected: "거절됨", blocked: "차단됨" };
const gateMessages = {
  pending: "관리자가 승인하면 바로 쓸 수 있어요. 그동안 예시를 둘러보세요.",
  blocked: "이 계정은 차단됐어요. 이용 문의는 관리자에게 해 주세요.",
  rejected: "가입 신청이 거절됐어요. 이용 문의는 관리자에게 해 주세요.",
};

function drawState() {
  fillConditions();
  renderFridge();
  renderMy();
  if (joinToken && accountId) showTab("join");
  else showTab(state.plan ? "plan" : "fridge");
}

function clearAccount() {
  controller?.abort();
  lookupRequest?.abort();
  stopChat();
  pendingDraft = null;
  clearTimeout(saveTimer);
  accountId = null;
  offline = false;
  initialized = false;
  state = parseState(null);
  account = {};
  share = { role: "none", members: [], invite: null };
  sharedView = null;
  inviteLink = null;
  fridgeView = planView = "mine";
  openedMeal = null;
  choice = { date: "", slot: "" };
  removed = [];
  lookups.clear();
  chat = { messages: [], attachment: null, draft: "", choosing: null, loaded: false };
  chosen.clear();
  photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  photos = [];
  renderPhotos();
  drawState();
  $("#pending-members").replaceChildren();
  $("#other-members").replaceChildren();
  $("#usage-totals").textContent = "";
}

const gateHeadings = {
  pending: "가입 신청이 접수됐어요",
  blocked: "이용할 수 없는 계정이에요",
  rejected: "가입이 거절됐어요",
};

function showGate(status, message = "") {
  stopChat();
  $("#app").hidden = true;
  $("#admin").hidden = true;
  $("#login").hidden = false;
  const pending = status.status === "pending";
  $("#providers").hidden = Boolean(status.authenticated || status.locked);
  $("#check-approval").hidden = !pending;
  $("#gate-account").hidden = !status.authenticated;
  // 첫 관리자는 승인 대기 상태에서 회원 관리로 들어가 본인을 승인해요.
  $("#gate-admin").hidden = !status.admin || isAdminPage;
  $("#home-link").hidden = !isAdminPage;
  $("#login-heading").textContent = gateHeadings[status.status] ?? (joinToken ? "공유 초대를 받았어요" : "냉장고 속 재료로 오늘 뭐 먹지?");
  const invite = joinToken && !isAdminPage
    ? (status.authenticated ? " 승인되면 초대를 수락할 수 있어요. 이 창에서 '승인 상태 확인'을 눌러 주세요." : " 초대를 수락하려면 먼저 로그인해 주세요.")
    : "";
  $("#login-message").textContent = (message || "사진 한 장이면 식단을 짜드려요.") + invite;
  // 승인 전에는 예시를 둘러볼 수 있어요. 대기 중이면 바로 보여줘요.
  const visitor = !isAdminPage && !status.authenticated;
  $("#show-sample").hidden = !visitor;
  $("#sample").hidden = !(!isAdminPage && pending) && !(visitor && sampleOpen);
}

function showApp(status) {
  $("#login").hidden = true;
  $("#app").hidden = false;
  renderMy();
  maxPhotos = status.maxPhotos ?? maxPhotos;
  $("#max-photos").textContent = String(maxPhotos);
  const banner = $("#banner");
  banner.textContent = "";
  if (status.mock) banner.textContent = "모의 모드: 결과는 예시 데이터이며 실제 AI를 호출하지 않아요.";
  else if (status.ready === false) banner.textContent = "서버에 API 키가 설정되지 않았어요. README를 참고해 주세요.";
  banner.hidden = !banner.textContent;
}

async function requestJson(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error("서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
  }
  const data = await response.json().catch(() => null);
  const failure = responseError(response.status, data);
  if (failure) {
    const error = new Error(failure);
    error.status = response.status;
    throw error;
  }
  return data;
}

function postJson(path, body, signal) {
  return requestJson(path, {
    method: "POST", headers: { "Content-Type": "application/json", ...accountHeaders() }, body: JSON.stringify(body),
    signal,
  });
}

let statusCheck;
function refreshStatus() {
  statusCheck ??= checkStatus().finally(() => { statusCheck = null; });
  return statusCheck;
}

async function checkStatus() {
  try {
    const status = await requestJson("/api/status");
    if (accountId !== (status.accountId ?? null) || (initialized && !offline && status.status !== "approved")) {
      clearAccount();
    }
    accountId = status.accountId ?? null;
    offline = status.authRequired === false;
    account = { name: status.name, provider: status.provider, ai: status.ai };
    $("#logout").hidden = !accountId;
    $("#delete-account").hidden = !accountId;
    $("#admin-link").hidden = !status.admin;
    if (isAdminPage && status.admin) {
      $("#login").hidden = true;
      $("#admin").hidden = false;
      await loadAdmin();
    } else if (status.locked || !status.authenticated || (!offline && status.status !== "approved") || isAdminPage) {
      const oauthFailed = new URLSearchParams(location.search).has("error");
      if (oauthFailed) history.replaceState(null, "", location.pathname);
      showGate(status, status.error ?? (isAdminPage && status.authenticated
        ? "관리자 계정으로 로그인해 주세요."
        : gateMessages[status.status] ?? (oauthFailed ? "로그인하지 못했어요. 다시 시도해 주세요." : "")));
    } else {
      showApp(status);
      if (!initialized) {
        let raw = null;
        if (offline) {
          try { raw = localStorage.getItem(STORAGE_KEY); } catch { /* 저장소를 쓸 수 없는 환경 */ }
        } else {
          raw = JSON.stringify(await requestJson("/api/state", { headers: accountHeaders() }));
        }
        state = parseState(raw);
        initialized = true;
        await refreshShare();
        drawState();
      } else {
        await refreshShare();
        if (["fridge", "plan", "my"].includes(currentTab) && !document.querySelector(":focus-within form")) {
          if (currentTab === "fridge") renderFridge();
          if (currentTab === "plan") renderPlan();
          if (currentTab === "my") renderMy();
        }
      }
    }
  } catch (error) {
    clearAccount();
    showGate({ locked: true }, error.message);
    $("#check-approval").hidden = false;
  }
}

const memberDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeZone: "Asia/Seoul" });
function aiSettingsForm(member, maxUserLimit) {
  const enabled = el("input", { type: "checkbox", checked: member.ai_enabled });
  const limit = el("input", {
    type: "number", min: 1, max: maxUserLimit, step: 1, placeholder: "기본값",
    value: member.ai_daily_limit ?? "",
  });
  const submit = el("button", { type: "submit", textContent: "AI 설정 저장" });
  return el("form", {
    className: "member-ai-settings",
    onsubmit: async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await postJson(`/api/admin/members/${member.id}/ai`, {
          enabled: enabled.checked,
          dailyLimit: limit.value === "" ? null : limit.valueAsNumber,
        });
        showAccountError();
        await loadAdmin();
      } catch (error) {
        if ([401, 403, 409].includes(error.status)) await refreshStatus();
        showAccountError(error.message);
      } finally {
        submit.disabled = false;
      }
    },
  },
  el("label", { className: "member-ai-access" }, enabled, "AI 이용 허용"),
  el("label", {}, member.effective_daily_limit === null ? "일반 세션 하루 한도 (비우면 기본값)" : "하루 한도 (비우면 기본값)", limit),
  submit);
}

function memberCard(member, maxUserLimit) {
  const { id, status, display_name: name, provider, created_at: createdAt, attempts, admin_attempts: adminAttempts,
    ai_enabled: aiEnabled, ai_daily_limit: dailyLimit, effective_daily_limit: effectiveLimit } = member;
  const limitLabel = effectiveLimit === null
    ? "관리자 세션 무제한"
    : `하루 ${effectiveLimit}회 (${dailyLimit === null ? "기본값" : "개별 설정"})`;
  const usage = adminAttempts ? `일반 ${attempts}회 · 관리자 ${adminAttempts}회` : `${attempts}회`;
  const actions = [];
  if (status === "pending") actions.push(["approve", "승인"]);
  if (status === "blocked" || status === "rejected") actions.push(["approve", "재승인"]);
  if (id !== accountId) {
    if (status === "pending") actions.push(["reject", "거절"]);
    if (status === "pending" || status === "approved") actions.push(["block", "차단"]);
    actions.push(["delete", "삭제"]);
  }
  return el("li", {},
    el("strong", { textContent: name }),
    el("p", { textContent: `${providerNames[provider]} · ${memberDate.format(new Date(createdAt))} 가입 · ${statusLabels[status]}` }),
    el("p", { textContent: `AI 이용 ${aiEnabled ? "허용" : "중지"} · ${limitLabel} · 오늘 ${usage}` }),
    aiSettingsForm(member, maxUserLimit),
    el("div", { className: "row" }, ...actions.map(([action, label]) => el("button", {
      type: "button",
      textContent: label,
      onclick: async (event) => {
        if (action === "delete" && !confirm(`${name} 회원과 저장 데이터(공유 그룹·채팅 포함)를 삭제할까요?`)) return;
        const target = event.currentTarget;
        target.disabled = true;
        try {
          await postJson(`/api/admin/members/${id}`, { action });
          showAccountError();
          await loadAdmin();
        } catch (error) {
          if ([401, 403, 409].includes(error.status)) await refreshStatus();
          showAccountError(error.message);
        } finally {
          target.disabled = false;
        }
      },
    }))),
  );
}

async function loadAdmin() {
  const data = await requestJson("/api/admin", { headers: accountHeaders() });
  $("#usage-totals").textContent = `AI 사용량 (한국 시간) · 일반 오늘 ${data.totals.today}/${data.globalLimit}회, 누적 ${data.totals.lifetime}회 · 관리자 오늘 ${data.totals.adminToday}회, 누적 ${data.totals.adminLifetime}회 · 기본 하루 한도 ${data.userLimit}회`;
  for (const [selector, pending] of [["#pending-members", true], ["#other-members", false]]) {
    const cards = data.members.filter((member) => (member.status === "pending") === pending)
      .map((member) => memberCard(member, data.maxUserLimit));
    $(selector).replaceChildren(...(cards.length ? cards : [el("li", { textContent: "해당 회원이 없어요." })]));
  }
}

for (const provider of document.querySelectorAll("[data-provider]")) {
  provider.onclick = async () => {
    for (const option of document.querySelectorAll("[data-provider]")) option.disabled = true;
    try {
      const { csrfToken } = await requestJson("/auth/csrf");
      const { url } = await requestJson(`/auth/signin/${provider.dataset.provider}`, {
        method: "POST", body: new URLSearchParams({ csrfToken }),
      });
      if (!url) throw new Error("로그인을 시작하지 못했어요.");
      location.assign(url);
    } catch (error) {
      showGate({}, error.message);
      for (const option of document.querySelectorAll("[data-provider]")) option.disabled = false;
    }
  };
}

async function endAccount(path, target) {
  target.disabled = true;
  try {
    if (path === "/api/logout") await flushDraft();
    await postJson(path, {});
    clearAccount();
    location.replace("/");
  } catch (error) {
    if ([401, 403, 409].includes(error.status)) await refreshStatus();
    showAccountError(error.message);
  } finally {
    target.disabled = false;
  }
}

for (const selector of ["#logout", "#gate-logout"]) {
  $(selector).onclick = (event) => endAccount("/api/logout", event.currentTarget);
}
for (const selector of ["#delete-account", "#gate-delete"]) {
  $(selector).onclick = (event) => {
    if (confirm("회원 탈퇴 시 재료, 조건, 식단과 장보기 체크, 공유 그룹·채팅·초대를 삭제해요. 탈퇴할까요?")) {
      endAccount("/api/account/delete", event.currentTarget);
    }
  };
}
$("#check-approval").onclick = refreshStatus;
$("#refresh-admin").onclick = refreshStatus;

if (isPrivacyPage) {
  $("#privacy").hidden = false;
} else {
  rememberInvite();
  if (!joinToken) {
    try { joinToken = sessionStorage.getItem(INVITE_KEY); } catch { /* 저장소를 쓸 수 없는 환경 */ }
  }
  refreshStatus();
  window.addEventListener("pageshow", (event) => { if (event.persisted) void refreshStatus(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void flushDraft();
    else void refreshStatus();
  });
}
