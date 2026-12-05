import { allergyNotice } from "./allergy.js";
import {
  DEFAULT_CONDITIONS,
  SAMPLE_PLAN,
  STORAGE_KEY,
  allergiesChanged,
  dayKcal,
  deletedMessage,
  encodeWithinLimit,
  estimateDays,
  expiryStatus,
  findOwned,
  formatDay,
  kcalText,
  localDay,
  makeIngredient,
  mealAt,
  mealIngredients,
  mergeIngredients,
  parseState,
  pastPlans,
  placeOptions,
  placeSuggestion,
  removeIngredients,
  replaceMeal,
  replacePlan,
  responseError,
  shareText,
  shopLinks,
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
let openedMeal = null; // { day, meal } 식단 안의 위치, 또는 { suggestion: true }
let choice = { date: "", slot: "" }; // 추천을 넣을 자리
let removed = []; // 메뉴 화면에서 삭제한 재료. 다시 "있음"으로 담으면 수량·기한까지 되돌려요.
let sampleOpen = false;
let cooked = null; // '요리했어요'에서 체크한 재료 id. 열지 않았으면 null
const selectedIngredients = new Set(); // 냉장고 목록에서 선택한 재료 id (선택 삭제용)
// 자주 쓰는 재료
const QUICK = ["계란", "두부", "양파", "대파", "우유", "김치", "감자", "당근", "애호박", "마늘", "돼지고기", "닭고기"];
const isAdminPage = location.pathname === "/admin";
const isPrivacyPage = location.pathname === "/privacy";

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
    const { ingredients, conditions, reviewed, checked } = state;
    pendingDraft = {
      id: accountId, revision: ++draftRevision,
      body: JSON.stringify({ ingredients, conditions, reviewed, checked: checked.slice(-200) }),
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

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

function showMessage(text, kind = "error") {
  const box = $("#message");
  box.textContent = text;
  box.className = kind === "info" ? "message info" : "message";
  box.hidden = !text;
  if (text) box.scrollIntoView({ block: "nearest" });
}

// 하위 화면이 어느 하단 탭에 속하는지
const PARENT_TAB = { fridge: "fridge", photo: "fridge", conditions: "fridge", plan: "plan", meal: "plan", shopping: "plan", my: "my" };

function showTab(name) {
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== name;
  for (const button of document.querySelectorAll("[data-tab]")) {
    const parent = name === "meal" && openedMeal?.suggestion ? "fridge" : PARENT_TAB[name];
    if (button.dataset.tab === parent) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  showMessage("");
  cooked = null;
  selectedIngredients.clear();
  $("#add-status").textContent = "";
  // 다른 화면에서 바뀐 내용을 반영해요.
  if (name === "fridge") renderFridge();
  if (name === "plan") renderPlan();
  if (name === "meal") renderMeal();
  if (name === "shopping") renderShopping();
  // 조건, 마이, 요청 칸은 같은 저장값이라 화면을 바꿀 때마다 다시 채워요.
  fillConditions();
  if (name === "my") {
    renderMy();
    renderHistory();
  }
  window.scrollTo(0, 0);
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
      el(
        "li",
        {},
        el("img", { src: photo.url, alt: `선택한 사진 ${index + 1}` }),
        el("button", {
          type: "button",
          textContent: "삭제",
          onclick: () => {
            URL.revokeObjectURL(photo.url);
            photos = photos.filter((p) => p !== photo);
            renderPhotos();
          },
        }),
      ),
    ),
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
    showTab("fridge");
    const added = state.ingredients.length - before;
    showMessage(
      ingredients.length === 0
        ? "사진에서 재료를 찾지 못했어요. 직접 추가해 주세요."
        : `재료 ${added}개를 추가했어요. 빠지거나 틀린 것이 없는지 확인해 주세요.`,
      "info",
    );
  } catch (error) {
    showMessage(error.message);
  }
}

// ---------- 2. 냉장고 ----------

const soonest = () => {
  const today = localDay();
  return sortByExpiry(state.ingredients).filter((item) => expiryStatus(item.expiry, today)?.level === "soon");
};

function expiryChip(item) {
  const status = expiryStatus(item.expiry, localDay());
  return status && el("span", { className: `chip ${status.level}`, textContent: `${item.estimated ? "예상 " : ""}${status.label}` });
}

/** 재료 목록은 그대로 두고 안내와 버튼만 다시 그려요. (입력 중에 포커스를 잃지 않게) */
function renderFridgeStatus() {
  const today = localDay();
  const urgent = soonest().filter((item) => item.name.trim());
  const expired = state.ingredients.filter((item) => expiryStatus(item.expiry, today)?.level === "expired");
  const notes = [];
  const named = (items) => items.map((item) => (item.estimated ? `${item.name}(예상)` : item.name)).join(", ");
  if (urgent.length) notes.push(`곧 기한이 끝나요: ${named(urgent)}. 먼저 써보세요.`);
  if (expired.length) notes.push(`기한이 지난 재료 ${expired.length}개는 식단에서 빼요.`);
  const guessed = expired.filter((item) => item.estimated);
  if (guessed.length) {
    notes.push(`${guessed.map((item) => item.name).join(", ")}은(는) 예상 기한이에요. 상태와 포장을 확인하고, 괜찮으면 날짜를 고치세요.`);
  }
  renderQuickAdd();
  $("#soon").textContent = notes.join(" ");
  $("#soon").hidden = !notes.length;
  const empty = state.ingredients.length === 0;
  $("#ingredient-inventory").hidden = empty;
  $("#ingredient-empty").hidden = !empty;
  $("#fridge-actions").hidden = empty;
  $("#review").hidden = empty || state.reviewed;
  $("#open-photo").className = empty ? "primary wide" : "outline wide";
}

/** review: false 는 유통기한만 바꾼 경우예요. 확인한 재료(이름·수량)는 그대로예요. */
function changed({ review = true } = {}) {
  if (review) state.reviewed = false;
  save();
  renderFridgeStatus();
}

function ingredientCard(item) {
  const summary = el("summary");
  const drawSummary = () => summary.replaceChildren(
    el("span", {},
      el("strong", { textContent: item.name || "(이름 없음)" }), " ",
      el("span", { className: "muted", textContent: item.quantity })),
    el("span", { className: "chips" },
      item.confidence === "low" && el("span", { className: "chip soon", textContent: "확실하지 않아요" }),
      expiryChip(item) || el("span", { className: "chip", textContent: "기한 없음" })),
  );
  const input = (key, props) =>
    el("input", {
      ...props,
      value: item[key],
      oninput: (event) => {
        item[key] = event.target.value;
        if (key === "name") {
          item.confidence = "high";
          // 이름이 바뀌면 이전 이름의 예상 기한은 버려요.
          if (item.estimated) item.expiry = date.value = "";
        }
        if (key !== "quantity") delete item.estimated;
        drawSummary();
        drawEstimate();
        changed({ review: key !== "expiry" });
      },
    });
  // 예상 기한 안내, 또는 비어 있을 때 채우는 버튼
  const estimate = el("div");
  const drawEstimate = () => {
    const children = [];
    if (item.estimated) {
      children.push(note("sub", "예상 기한이에요. 실제 포장 기한과 다를 수 있어요. 날짜를 고치면 직접 넣은 기한이 돼요."));
    } else if (!item.expiry && estimateDays(item.name) !== null) {
      children.push(el("button", {
        type: "button", className: "estimate", textContent: "예상 기한 넣기 (오늘 산 경우)",
        onclick: () => {
          Object.assign(item, withExpiry(item, localDay()));
          date.value = item.expiry;
          drawSummary();
          drawEstimate();
          changed({ review: false });
        },
      }));
    }
    estimate.replaceChildren(...children);
  };
  const date = input("expiry", { type: "date" });
  drawSummary();
  drawEstimate();
  const select = el("input", {
    type: "checkbox", className: "ingredient-select", ariaLabel: `${item.name || "이름 없음"} 선택`,
    checked: selectedIngredients.has(item.id),
    onchange: (event) => {
      if (event.target.checked) selectedIngredients.add(item.id);
      else selectedIngredients.delete(item.id);
      updateSelection();
    },
  });
  return el("li", { className: "ingredient" },
    el("label", { className: "ingredient-select-target" }, select),
    el("details", {},
      summary,
      el("div", { className: "row" },
        input("name", { type: "text", maxLength: 40, ariaLabel: "재료 이름", placeholder: "재료 이름" }),
        input("quantity", { type: "text", maxLength: 30, className: "quantity", ariaLabel: "수량", placeholder: "수량" })),
      el("div", { className: "row" },
        el("label", {}, "유통기한 (선택)", date),
        el("button", {
          type: "button",
          textContent: "삭제",
          onclick: () => {
            state.ingredients = state.ingredients.filter((i) => i !== item);
            changed();
            renderFridge();
          },
        })),
      estimate,
    ),
  );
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
    return el("button", {
      type: "button", textContent: owned ? `✓ ${name}` : `+ ${name}`, disabled: owned,
      ariaLabel: owned ? `${name} 있음` : `${name} 추가`,
      onclick: () => addIngredients(name),
    });
  }));
}

/** 지워졌거나 더 없는 재료의 선택은 걸러요. */
function pruneSelection() {
  const ids = new Set(state.ingredients.map((item) => item.id));
  for (const id of selectedIngredients) if (!ids.has(id)) selectedIngredients.delete(id);
}

function updateSelection() {
  const count = selectedIngredients.size;
  const total = state.ingredients.length;
  const selectAll = $("#select-all-ingredients");
  selectAll.checked = total > 0 && count === total;
  selectAll.indeterminate = count > 0 && count < total;
  $("#ingredient-selection-count").textContent = count ? `${count}개 선택` : `재료 ${total}개`;
  $("#delete-selected").disabled = count === 0;
}

function toggleAllIngredients(event) {
  const checked = event.currentTarget.checked;
  selectedIngredients.clear();
  if (checked) {
    for (const item of state.ingredients) selectedIngredients.add(item.id);
  }
  for (const checkbox of $("#ingredient-list").querySelectorAll(".ingredient-select")) {
    checkbox.checked = checked;
  }
  updateSelection();
}

function deleteSelected() {
  const count = selectedIngredients.size;
  if (!count) return;
  state.ingredients = state.ingredients.filter((item) => !selectedIngredients.has(item.id));
  selectedIngredients.clear();
  changed();
  renderFridge();
  showMessage(`재료 ${count}개를 삭제했어요.`, "info");
  $(state.ingredients.length ? "#select-all-ingredients" : "#add-name").focus();
}

function renderFridge() {
  pruneSelection();
  $("#today").textContent = formatDay(localDay(), "");
  $("#today-request").value = state.conditions.notes ?? "";
  $("#suggested").replaceChildren(...[suggestionCard()].filter(Boolean));
  $("#ingredient-list").replaceChildren(...sortByExpiry(state.ingredients).map(ingredientCard));
  updateSelection();
  renderFridgeStatus();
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
  renderFridge();
  showMessage("재료를 확인했어요. 이제 식단을 만들 수 있어요.", "info");
}

/** 식단을 만들기 전에는 재료 확인을 건너뛸 수 없어요. */
function needsReview() {
  if (state.reviewed && state.ingredients.length > 0) return false;
  showTab("fridge");
  showMessage(state.ingredients.length
    ? "먼저 재료 목록을 확인하고 '확인 완료'를 눌러 주세요."
    : "먼저 재료를 추가해 주세요.");
  return true;
}

// ---------- 3. 조건과 만들기 ----------

const form = $("#conditions-form");
const myForm = $("#my-form");

function fillConditions() {
  for (const key of Object.keys(DEFAULT_CONDITIONS)) form.elements[key].value = state.conditions[key] ?? "";
  for (const key of ["allergies", "dislikes"]) myForm.elements[key].value = state.conditions[key] ?? "";
  $("#today-request").value = state.conditions.notes ?? "";
  drawAllergyHints();
}

function drawAllergyHints() {
  const text = allergyNotice(state.conditions.allergies);
  for (const selector of ["#allergy-hint", "#my-allergy-hint"]) {
    $(selector).textContent = text;
    $(selector).hidden = !text;
  }
}

const NUMBER_FIELDS = ["maxMinutes", "days", "mealsPerDay"];

/** 고친 칸 하나만 저장해요. 폼 전체를 읽으면 오래된 칸이 최신 값(알레르기 등)을 덮어써요. */
function editCondition({ target }) {
  const { name, value } = target;
  const next = !NUMBER_FIELDS.includes(name) ? value : value === "" ? DEFAULT_CONDITIONS[name] : Number(value);
  state.conditions = { ...state.conditions, [name]: next };
  if (name === "allergies") drawAllergyHints();
  save();
}

function loadingInfo(conditions) {
  const line = (label, text, kind) => el("div", { className: "line" },
    el("span", { textContent: label }), el("span", { className: `chip ${kind}`, textContent: text }));
  const first = soonest().map((item) => item.name);
  const request = conditions.notes.trim();
  return [
    conditions.allergies.trim() && line("알레르기 제외", conditions.allergies.trim(), "expired"),
    conditions.dislikes.trim() && line("싫어하는 음식", conditions.dislikes.trim(), ""),
    first.length > 0 && line("먼저 사용", first.slice(0, 3).join(", "), "soon"),
    request && note("muted", `요청: ${request}`),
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
      !confirm("기존 식단(직접 넣은 끼니 포함)이 새 식단으로 바뀌어요. 기존 식단은 마이의 '지난 식단'에 남아요. 계속할까요?")) return;
  try {
    const { conditions } = state;
    const plan = await requestPlan(conditions, "식단을 짜고 있어요");
    state.plan = replacePlan(state.plan, { ...plan, conditions: { allergies: conditions.allergies } });
    state.suggestion = null;
    state.checked = [];
    openedMeal = null;
    save();
    showTab("plan");
  } catch (error) {
    showMessage(error.message);
  }
}

/** 오늘 한 끼는 추천만 받아요. 식단과 장보기 체크는 그대로예요. */
async function generateToday() {
  showMessage("");
  if (needsReview()) return;
  try {
    const { suggestion } = await requestPlan(todayConditions(state.conditions), "오늘 한 끼를 고르고 있어요", { suggestion: true });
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
  showTab("meal");
}

function suggestionCard() {
  const suggestion = currentSuggestion();
  return suggestion && el("div", { className: "card notice" },
    el("p", {}, "오늘 한 끼 추천", el("br"), el("strong", { textContent: suggestion.meal.name })),
    el("button", { type: "button", className: "outline wide", textContent: "추천 보기", onclick: openSuggestion }));
}

/** 식단의 일부를 바꿔요. 새로 살 것이 된 항목은 예전 체크를 풀어요. */
function usePlan(plan, today) {
  const names = (value) => shoppingList(value, state.ingredients, today).map((item) => item.name);
  const before = new Set(names(state.plan));
  const added = new Set(names(plan).filter((item) => !before.has(item)));
  state.plan = plan;
  state.checked = state.checked.filter((item) => !added.has(item));
}

async function placeIntoPlan(button) {
  button.disabled = true;
  const id = accountId;
  const today = localDay();
  const { date, slot } = choice;
  const { allergies } = state.conditions;
  try {
    let plan;
    if (offline) {
      plan = placeSuggestion(state.plan, state.suggestion, { date, slot, today, ingredients: state.ingredients, allergies });
    } else {
      // 서버는 저장된 재료와 알레르기를 보고 넣어요.
      await flushDraft();
      if (pendingDraft) throw new Error("재료를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
      ({ plan } = await postJson("/api/plan/place", { id: state.suggestion.id, date, slot, today, allergies }));
    }
    if (id !== accountId) return;
    const { name } = state.suggestion.meal;
    usePlan(plan, today);
    state.suggestion = null;
    openedMeal = null;
    choice = { date: "", slot: "" };
    save();
    showTab("plan");
    showMessage(`${shortDay(date)} ${slot}에 '${name}' 넣었어요.`, "info");
  } catch (error) {
    if ([401, 403].includes(error.status)) await refreshStatus();
    showMessage(error.message);
    button.disabled = false;
  }
}

/** 날짜와 끼니를 고르기 전에는 아무것도 바뀌지 않아요. */
function placeCard(suggestion) {
  const today = localDay();
  const options = placeOptions(state.plan, today);
  const hasPlan = state.plan?.days.some((day) => day.date >= today);
  const select = (label, placeholder) => el("select", { ariaLabel: label }, el("option", { value: "", textContent: placeholder }));
  const dates = select("날짜", "날짜 선택");
  const slots = select("끼니", "끼니 선택");
  const preview = el("p", { className: "sub" });
  const button = el("button", { type: "button", className: "primary wide", textContent: "식단에 넣기" });
  const blocked = allergiesChanged(suggestion, state.conditions.allergies);
  const day = () => options.find((option) => option.date === choice.date);
  const update = () => {
    const meal = day()?.meals.find((m) => m.slot === choice.slot);
    button.disabled = blocked || !meal;
    preview.textContent = !meal ? "" : meal.name ? `'${meal.name}' 대신 '${suggestion.meal.name}'` : `'${suggestion.meal.name}' 추가`;
    preview.hidden = !meal;
  };
  const fillSlots = () => {
    const meals = day()?.meals ?? [];
    if (!meals.some((m) => m.slot === choice.slot)) choice.slot = "";
    slots.replaceChildren(slots.options[0], ...meals.map((m) => el("option", { value: m.slot, textContent: m.slot })));
    slots.value = choice.slot;
  };
  dates.append(...options.map((option) => el("option", {
    value: option.date, textContent: [option.date === today && "오늘", shortDay(option.date)].filter(Boolean).join(" "),
  })));
  if (!day()) choice.date = "";
  dates.value = choice.date;
  fillSlots();
  update();
  dates.onchange = () => {
    choice.date = dates.value;
    fillSlots();
    update();
  };
  slots.onchange = () => {
    choice.slot = slots.value;
    update();
  };
  button.onclick = () => placeIntoPlan(button);
  return el("div", { className: "card" },
    el("h2", { textContent: "식단에 넣기" }),
    note("sub", hasPlan
      ? "고른 자리의 메뉴만 바뀌어요. 넣기 전에는 지금 식단이 그대로예요."
      : `앞으로의 식단이 없어요. 날짜와 끼니를 고르면 이 한 끼로 식단을 시작해요.${state.plan ? " 이전 식단은 마이의 '지난 식단'에 남아요." : ""}`),
    el("div", { className: "row split" }, dates, slots),
    preview,
    blocked && note("message", "알레르기 설정이 바뀌어 넣을 수 없어요. 다시 추천받아 주세요."),
    button);
}

// ---------- 4. 식단 ----------

const note = (className, textContent) => el("p", { className, textContent });
const KCAL_NOTE = "칼로리는 AI가 추정한 1인분 값이라 실제와 다를 수 있어요.";

/** 알레르기 경고는 식단과 메뉴 화면의 맨 위에 둬요. */
function allergyWarnings(plan, kind = "식단") {
  const allergies = plan.conditions?.allergies?.trim();
  return [
    allergies && note("warning", `알레르기(${allergies}) 제외로 만든 ${kind}이에요. AI는 틀릴 수 있으니 재료와 가공식품 성분표를 꼭 직접 확인하세요.`),
    allergiesChanged(plan, state.conditions.allergies) &&
      note("message", `알레르기 설정이 바뀌었어요. 이 ${kind}에는 반영되지 않았으니 새로 만들어 주세요.`),
  ];
}

const shortDay = (day) => formatDay(day, "").replace(/^\d+월 /, "");

function planSubtitle(plan) {
  const short = (day) => day.slice(5).replace("-", ".");
  const [first, last] = [plan.days[0].date, plan.days.at(-1).date];
  return `${short(first)}${first === last ? "" : ` – ${short(last)}`} · 하루 ${plan.days[0].meals.length}끼`;
}

function mealRow(meal, position) {
  return el("button", {
    type: "button",
    className: "meal-row",
    onclick: () => {
      openedMeal = position;
      showTab("meal");
    },
  },
  el("span", {}, el("span", { className: "slot", textContent: meal.slot }), el("strong", { textContent: meal.name })),
  el("span", { className: "right" },
    el("span", { className: "muted", textContent: kcalText(meal.kcal) || (meal.cookMinutes ? `${meal.cookMinutes}분` : "") }),
    meal.warnings.length > 0 && el("span", { className: "chip soon", textContent: "주의" })));
}

function renderPlan() {
  const root = $("#plan");
  const { plan } = state;
  const create = (textContent, className) => el("button", { type: "button", className, textContent, onclick: () => showTab("conditions") });
  if (!plan?.days.length) {
    root.replaceChildren(...[
      el("h1", { textContent: "이번 주 식단" }),
      suggestionCard(),
      note("card sub", "아직 만든 식단이 없어요."),
      create("식단 만들기", "primary wide"),
    ].filter(Boolean));
    return;
  }
  const today = localDay();
  const { expired = [], allergens = [] } = plan.excluded ?? {};
  const shopping = shoppingList(plan, state.ingredients, today);
  const extra = [
    allergens.length > 0 && note("", `알레르기 때문에 제외한 재료: ${allergens.join(", ")}`),
    expired.length > 0 && note("", `유통기한이 지나 제외한 재료: ${expired.join(", ")}`),
    plan.notes && note("", plan.notes),
  ].filter(Boolean);
  root.replaceChildren(
    ...[
      el("h1", { textContent: "이번 주 식단" }),
      note("sub", planSubtitle(plan)),
      suggestionCard(),
      ...allergyWarnings(plan),
      plan.days.at(-1).date < today && note("warning", "지난 날짜에 만든 식단이에요. 새로 만들어 주세요."),
      ...plan.days.flatMap((day, d) => {
        const total = dayKcal(day);
        return [
          el("h2", {
            className: "label",
            textContent: [day.date === today && "오늘", shortDay(day.date), total && kcalText(total)].filter(Boolean).join(" · "),
          }),
          el("div", { className: "card meals" }, ...day.meals.map((meal, m) => mealRow(meal, { day: d, meal: m }))),
        ];
      }),
      plan.days.some((day) => day.meals.some((meal) => kcalText(meal.kcal))) && note("sub", KCAL_NOTE),
      extra.length > 0 && el("details", { className: "card" }, el("summary", { textContent: "제외한 재료·참고" }), ...extra),
      shopping.length > 0 && el("button", {
        type: "button", className: "primary wide", textContent: `장보기 ${shopping.length}개 보기`, onclick: () => showTab("shopping"),
      }),
      create("새 식단 만들기", "outline wide"),
    ].filter(Boolean),
  );
}

// ---------- 5. 메뉴 상세 ----------

function shopRow(name) {
  return el("div", { className: "shop" }, ...shopLinks(name).map(({ label, store, url }) =>
    el("a", { className: store, href: url, target: "_blank", rel: "noopener noreferrer", textContent: `${label} ↗` })));
}

function deleteOwned(item, meal, past) {
  removed.push(item);
  state.ingredients = state.ingredients.filter((i) => i !== item);
  save();
  renderMeal();
  showMessage(deletedMessage(item.name, meal, state.ingredients, past), "info");
}

function markOwned(name) {
  if (state.ingredients.length >= 100) return showMessage("재료는 100개까지 가능해요.");
  const previous = removed.filter((item) => findOwned(name, [item]));
  removed = removed.filter((item) => !previous.includes(item));
  state.ingredients.push(...(previous.length ? previous : [makeIngredient({ name: name.slice(0, 40) })]));
  save();
  renderMeal();
  showMessage(`'${name}'을(를) 냉장고에 담았어요.`, "info");
}

function finishCooking(past) {
  const { left, used } = removeIngredients(state.ingredients, cooked);
  state.ingredients = left;
  removed.push(...used);
  cooked = null;
  save();
  renderMeal();
  showMessage(`냉장고에서 지웠어요: ${used.map((item) => item.name).join(", ")}.${past ? "" : " 남은 식단에 필요하면 장보기에 담겨요."}`, "info");
}

/** 다 쓴 재료만 골라 지워요. 처음에는 아무것도 체크하지 않아요. */
function cookedSection(items, past) {
  if (!cooked) {
    return el("button", {
      type: "button", className: "outline wide", textContent: "요리했어요",
      onclick: () => {
        cooked = new Set();
        renderMeal();
        $("#cooked").scrollIntoView({ block: "nearest" });
      },
    });
  }
  const confirmButton = el("button", { type: "button", className: "primary wide", onclick: () => finishCooking(past) });
  const update = () => {
    const count = items.filter((item) => cooked.has(item.id)).length;
    confirmButton.disabled = count === 0;
    confirmButton.textContent = count ? `${count}개 냉장고에서 지우기` : "다 쓴 재료를 체크하세요";
  };
  update();
  return el("div", { className: "card", id: "cooked" },
    el("h2", { textContent: "다 쓴 재료가 있나요?" }),
    note("sub", "체크한 것만 냉장고에서 지워요. 남은 재료는 그대로 두세요."),
    ...items.map((item) => el("label", { className: "check" },
      el("input", {
        type: "checkbox", checked: cooked.has(item.id),
        onchange: (event) => {
          if (event.target.checked) cooked.add(item.id);
          else cooked.delete(item.id);
          update();
        },
      }),
      el("span", { textContent: [item.name, item.quantity].filter(Boolean).join(" ") }),
      expiryChip(item))),
    confirmButton,
    el("button", {
      type: "button", className: "outline wide", textContent: "취소",
      onclick: () => {
        cooked = null;
        renderMeal();
      },
    }));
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
    cooked = null;
    renderMeal();
    showMessage(`'${name}' 대신 '${mealAt(state.plan, date, slot).name}'(으)로 바꿨어요.`, "info");
  } catch (error) {
    showMessage(`${error.message} 기존 메뉴는 그대로예요.`);
  }
}

function swapSection(date, meal) {
  return el("div", {},
    el("button", { type: "button", className: "outline wide", textContent: "다른 메뉴", onclick: () => swapMeal(date, meal) }),
    note("sub center", "이 끼니만 새로 골라요. AI 1회 사용(알레르기 검사에 걸리면 1회 더). 바꾸면 지금 메뉴는 남지 않아요."));
}

function renderMeal() {
  const root = $("#meal");
  const suggestion = openedMeal?.suggestion ? currentSuggestion() : null;
  const day = suggestion ?? state.plan?.days[openedMeal?.day];
  const meal = suggestion ? suggestion.meal : day?.meals[openedMeal?.meal];
  const back = $("#meal-back");
  back.dataset.go = suggestion ? "fridge" : "plan";
  back.textContent = suggestion ? "← 냉장고" : "← 식단";
  if (!meal) {
    root.replaceChildren();
    return;
  }
  const { have, missing } = mealIngredients(meal, state.ingredients);
  const past = day.date < localDay();
  // 같은 이름이 여러 개면 모두 보여줘요.
  const usable = state.ingredients.filter((item) => have.some((owned) => findOwned(owned.name, [item])));
  // 추천은 식단에 넣기 전까지 장보기에 담기지 않아요.
  const listed = !suggestion && !past;
  // 추천에서 넣은 끼니는 그 끼니에 적용한 알레르기를 따로 가져요.
  const applied = suggestion ?? (meal.allergies === undefined ? state.plan : { conditions: { allergies: meal.allergies } });
  const haveRow = (item) => el("div", { className: "have-row" },
    el("span", { className: "have-name", textContent: `✅ ${[item.name, item.quantity].filter(Boolean).join(" ")}` }),
    expiryChip(item),
    el("button", {
      type: "button", className: "delete", textContent: "삭제", ariaLabel: `${item.name} 삭제`,
      onclick: () => deleteOwned(item, meal, !listed),
    }));
  const kcal = kcalText(meal.kcal);
  root.replaceChildren(
    ...[
      el("h1", { textContent: meal.name }),
      note("sub", [suggestion ? "오늘 한 끼 추천" : `${shortDay(day.date)} ${meal.slot}`, meal.cookMinutes && `${meal.cookMinutes}분`, kcal && `1인분 ${kcal}`].filter(Boolean).join(" · ")),
      ...allergyWarnings(applied, suggestion ? "추천" : "식단"),
      ...meal.warnings.map((text) => note("warning", text)),
      el("h2", { className: "label", textContent: `있는 재료 ${have.length}` }),
      have.length > 0
        ? el("div", { className: "card" }, ...have.map(haveRow))
        : note("card sub", "냉장고에 있는 재료가 없어요."),
      el("h2", { className: "label", textContent: `없는 재료 ${missing.length}` }),
      ...missing.map((name) => el("div", { className: "card" },
        el("button", { type: "button", className: "missing-row", onclick: () => markOwned(name) },
          el("span", { textContent: `❌ ${name}` }),
          el("span", { className: "chip", textContent: listed ? "장보기에 담김" : "없음" })),
        shopRow(name))),
      note("sub", "삭제하면 냉장고 목록에서 지워져요. 집에 있는 재료는 없는 재료를 눌러 '있음'으로 담으세요. 물·소금·후추·설탕·식용유는 있다고 봐요."),
      el("details", { className: "card" },
        el("summary", {}, el("strong", { textContent: "조리법 보기" })),
        el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step })))),
      kcal && note("sub", KCAL_NOTE),
      usable.length > 0 && cookedSection(usable, !listed),
      !suggestion && !past && swapSection(day.date, meal),
      suggestion && placeCard(suggestion),
    ].filter(Boolean),
  );
}

// ---------- 6. 장보기 ----------

const currentShopping = () => shoppingList(state.plan, state.ingredients, localDay());
const shoppingConditions = { price: "가격 낮은순", quality: "프리미엄 검색", organic: "유기농 검색" };

function shoppingProduct(name) {
  const initialMessage = "상품 찾기를 눌러 가격을 확인하세요.";
  const result = el("div", { className: "shopping-result", ariaLive: "polite", textContent: initialMessage });
  let request;
  const select = el("select", { ariaLabel: `${name} 검색 조건` },
    ...Object.entries(shoppingConditions).map(([value, label]) => el("option", { value, textContent: label })));
  const lookup = el("button", { type: "button", className: "outline", textContent: "상품 찾기", onclick: async () => {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const preference = select.value;
    const searchName = name + ({ price: "", quality: " 프리미엄", organic: " 유기농" }[preference]);
    lookup.disabled = true;
    result.textContent = "상품 정보를 불러오고 있어요.";
    try {
      const response = await fetch("/api/shopping/product", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, preference }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Lookup failed");
      const { configured, product } = await response.json();
      if (controller.signal.aborted) return;
      if (!product) {
        result.replaceChildren(configured ? "조건에 맞는 상품을 찾지 못했어요." : "상품 가격 조회가 설정되지 않았어요.", shopRow(searchName));
        return;
      }
      result.replaceChildren(
        el("a", { href: product.url, target: "_blank", rel: "noopener noreferrer", textContent: product.name }),
        el("span", { textContent: product.price === null ? "가격 확인 필요" : `${product.price.toLocaleString("ko-KR")}원` }),
        el("span", { textContent: product.inStock === true ? "재고 있음" : product.inStock === false ? "품절" : "재고 확인 필요" }),
        el("span", { className: "sub", textContent: "쿠팡 · 조회 시점 기준. 배송지와 옵션에 따라 달라질 수 있어요." }),
      );
    } catch {
      if (!controller.signal.aborted) result.replaceChildren("상품 정보를 불러오지 못했어요.", shopRow(searchName));
    } finally {
      if (request === controller) lookup.disabled = false;
    }
  } });
  select.onchange = () => {
    request?.abort();
    result.textContent = initialMessage;
  };
  return { controls: el("div", { className: "shopping-result" }, select, lookup), result };
}

function renderShopping() {
  const items = currentShopping();
  $("#shopping-list").replaceChildren(...items.map((item) => {
    const checked = state.checked.includes(item.name);
    const card = el("tr", { className: checked ? "checked" : "" });
    const { controls, result } = shoppingProduct(item.name);
    card.append(
      el("td", {},
        el("input", {
          type: "checkbox",
          checked,
          ariaLabel: `${item.name} 구매 완료`,
          onchange: (event) => {
            state.checked = state.checked.filter((name) => name !== item.name);
            if (event.target.checked) state.checked.push(item.name);
            card.className = event.target.checked ? "checked" : "";
            save();
          },
        })),
      el("th", { scope: "row" }, item.name, el("span", { className: "sub", textContent: ` · ${item.count}끼` })),
      el("td", {}, controls),
      el("td", {}, result, shopRow(item.name)),
    );
    return card;
  }));
  $("#shopping-table").hidden = items.length === 0;
  $("#shopping-empty").hidden = items.length > 0;
  $("#shopping-actions").hidden = items.length === 0;
  $("#share-text").hidden = true;
}

/** 아직 체크하지 않은 항목만 내보내요. */
function remainingText() {
  const left = currentShopping().filter((item) => !state.checked.includes(item.name));
  if (!left.length) {
    showMessage("모두 체크했어요. 보낼 항목이 없어요.", "info");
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
    $("#share-text").select();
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

// ---------- 7. 마이 ----------

const providerNames = { google: "Google", kakao: "카카오", naver: "네이버" };

function renderMy() {
  const { name, provider, ai } = account;
  $("#my-name").textContent = name ? `${name} 님` : "마이";
  $("#my-provider").textContent = provider ? `${providerNames[provider]} 로그인` : offline ? "로그인 없는 예시 모드" : "";
  let left = offline ? "제한 없음" : "-";
  let hint = "";
  if (ai) {
    if (!ai.enabled) left = "이용 중지";
    else if (ai.unlimited) left = "제한 없음";
    else left = `${ai.remaining} / ${ai.limit}회`;
    if (ai.shared) hint = "오늘 냉털 전체 이용 한도 때문에 남은 횟수가 줄었어요.";
    else if (!ai.unlimited && ai.enabled) hint = "한국 시간 자정에 초기화돼요.";
  }
  $("#my-ai").textContent = left;
  $("#my-ai-note").textContent = hint;
  $("#my-ai-note").hidden = !hint;

  let usage = "";
  if (ai && !ai.enabled) usage = "AI 이용이 중지되어 있어요.";
  else if (ai && !ai.unlimited) usage = `오늘 남은 AI 횟수 ${ai.remaining}회 · 만들 때 1회 사용 (알레르기 검사에 걸리면 1회 더)`;
  for (const node of document.querySelectorAll("[data-ai-hint]")) node.textContent = usage;
}

// ---------- 지난 식단 (보기만 해요) ----------

function pastMeal(meal) {
  const items = (label, list) => list.length > 0 && `${label}: ${list.join(", ")}`;
  return el("details", { className: "card" },
    el("summary", {},
      el("span", {}, el("span", { className: "slot", textContent: meal.slot }), el("strong", { textContent: meal.name })),
      el("span", { className: "muted", textContent: kcalText(meal.kcal) })),
    note("muted", [meal.cookMinutes && `${meal.cookMinutes}분`, items("있던 재료", meal.usedIngredients), items("살 재료", meal.missingIngredients)]
      .filter(Boolean).join(" · ")),
    el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step }))));
}

function pastCard(plan) {
  const allergies = plan.conditions?.allergies?.trim();
  return el("details", { className: "card" },
    el("summary", {}, el("strong", { textContent: planSubtitle(plan) })),
    allergies && note("sub", `만들 때 제외한 알레르기: ${allergies}`),
    allergiesChanged(plan, state.conditions.allergies) &&
      note("warning", "지금 알레르기 설정이 반영되지 않은 식단이에요. 따라 만들기 전에 재료를 확인하세요."),
    ...plan.days.flatMap((day) => [
      el("h2", { className: "label", textContent: formatDay(day.date, "") }),
      ...day.meals.map(pastMeal),
    ]));
}

function renderHistory() {
  const past = pastPlans(state.plan);
  $("#history").replaceChildren(
    el("h2", { className: "label", textContent: "지난 식단" }),
    ...(past.length ? past.map(pastCard) : [note("card sub", "새 식단을 만들면 이전 식단이 여기에 남아요.")]),
    note("sub", "최근 5개까지 남겨요. 칼로리는 AI 추정치예요."),
  );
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
    el("p", {}, el("span", { className: "chip", textContent: "예시" }), " ",
      el("span", { className: "muted", textContent: "실제 AI 결과가 아니라 미리 만든 예시예요." })),
    ...SAMPLE_PLAN.days.flatMap((day, index) => [
      el("h2", { className: "label", textContent: `${index === 0 ? "첫째" : "둘째"} 날 · ${kcalText(dayKcal(day))}` }),
      ...day.meals.map((meal) => el("details", { className: "card" },
        el("summary", {},
          el("span", {}, el("span", { className: "slot", textContent: meal.slot }), el("strong", { textContent: meal.name })),
          el("span", { className: "muted", textContent: kcalText(meal.kcal) })),
        note("muted", `${meal.cookMinutes}분 · 있는 재료: ${meal.usedIngredients.join(", ")}` +
          (meal.missingIngredients.length ? ` · 살 재료: ${meal.missingIngredients.join(", ")}` : "")),
        el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step }))))),
    ]),
    note("sub", KCAL_NOTE),
  );
}

// ---------- 화면 연결 ----------

for (const button of document.querySelectorAll("[data-tab]")) button.onclick = () => showTab(button.dataset.tab);
for (const button of document.querySelectorAll("[data-go]")) button.onclick = () => showTab(button.dataset.go);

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
$("#select-all-ingredients").onchange = toggleAllIngredients;
$("#delete-selected").onclick = deleteSelected;
$("#clear-ingredients").onclick = () => {
  if (!confirm("재료 목록을 모두 지울까요?")) return;
  state.ingredients = [];
  changed();
  renderFridge();
};

form.oninput = editCondition;
form.onsubmit = generate;
myForm.oninput = editCondition;
myForm.onsubmit = (event) => event.preventDefault();
$("#today-meal").onclick = generateToday;
// 조건 화면의 '추가 요청'과 같은 저장값이에요.
$("#today-request").oninput = (event) => {
  state.conditions = { ...state.conditions, notes: event.target.value };
  save();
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
  renderPlan();
  renderMeal();
  renderShopping();
  renderMy();
  showTab(state.plan ? "plan" : "fridge");
}

function clearAccount() {
  controller?.abort();
  pendingDraft = null;
  clearTimeout(saveTimer);
  accountId = null;
  offline = false;
  initialized = false;
  state = parseState(null);
  account = {};
  openedMeal = null;
  choice = { date: "", slot: "" };
  removed = [];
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
  $("#login-heading").textContent = gateHeadings[status.status] ?? "냉장고 속 재료로 오늘 뭐 먹지?";
  $("#login-message").textContent = message || "사진 한 장이면 식단을 짜드려요.";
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
  } catch {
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

function postJson(path, body) {
  return requestJson(path, {
    method: "POST", headers: { "Content-Type": "application/json", ...accountHeaders() }, body: JSON.stringify(body),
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
      if (!initialized) {
        let raw = null;
        if (offline) {
          try { raw = localStorage.getItem(STORAGE_KEY); } catch { /* 저장소를 쓸 수 없는 환경 */ }
        } else {
          raw = JSON.stringify(await requestJson("/api/state", { headers: accountHeaders() }));
        }
        state = parseState(raw);
        initialized = true;
        drawState();
      }
      showApp(status);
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
  const button = el("button", { type: "submit", textContent: "AI 설정 저장" });
  return el("form", {
    className: "member-ai-settings",
    onsubmit: async (event) => {
      event.preventDefault();
      button.disabled = true;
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
        button.disabled = false;
      }
    },
  },
  el("label", { className: "member-ai-access" }, enabled, "AI 이용 허용"),
  el("label", {}, member.effective_daily_limit === null ? "일반 세션 하루 한도 (비우면 기본값)" : "하루 한도 (비우면 기본값)", limit),
  button);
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
        if (action === "delete" && !confirm(`${name} 회원과 저장 데이터를 삭제할까요?`)) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await postJson(`/api/admin/members/${id}`, { action });
          showAccountError();
          await loadAdmin();
        } catch (error) {
          if ([401, 403, 409].includes(error.status)) await refreshStatus();
          showAccountError(error.message);
        } finally {
          button.disabled = false;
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

for (const button of document.querySelectorAll("[data-provider]")) {
  button.onclick = async () => {
    for (const option of document.querySelectorAll("[data-provider]")) option.disabled = true;
    try {
      const { csrfToken } = await requestJson("/auth/csrf");
      const { url } = await requestJson(`/auth/signin/${button.dataset.provider}`, {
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

async function endAccount(path, button) {
  button.disabled = true;
  try {
    if (path === "/api/logout") await flushDraft();
    await postJson(path, {});
    clearAccount();
    location.replace("/");
  } catch (error) {
    if ([401, 403, 409].includes(error.status)) await refreshStatus();
    showAccountError(error.message);
  } finally {
    button.disabled = false;
  }
}

for (const selector of ["#logout", "#gate-logout"]) {
  $(selector).onclick = (event) => endAccount("/api/logout", event.currentTarget);
}
for (const selector of ["#delete-account", "#gate-delete"]) {
  $(selector).onclick = (event) => {
    if (confirm("회원 탈퇴 시 재료, 조건, 식단(지난 식단 포함)과 장보기 체크를 삭제해요. 탈퇴할까요?")) {
      endAccount("/api/account/delete", event.currentTarget);
    }
  };
}
$("#check-approval").onclick = refreshStatus;
$("#refresh-admin").onclick = refreshStatus;

if (isPrivacyPage) {
  $("#privacy").hidden = false;
} else {
  refreshStatus();
  window.addEventListener("pageshow", (event) => { if (event.persisted) void refreshStatus(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void flushDraft();
    else void refreshStatus();
  });
}
