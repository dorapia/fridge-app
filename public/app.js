import { DEFAULT_CONDITIONS, STORAGE_KEY, formatDay, localDay, makeIngredient, mergeIngredients, parseState } from "./lib.js";

// 모델·사용자 문자열은 항상 textContent / value 로만 넣어요. innerHTML 은 쓰지 않아요.

const $ = (selector) => document.querySelector(selector);
const MAX_SIDE = 1568;

let maxPhotos = 5;
let photos = []; // { data, mediaType, url } - 저장하지 않아요
let controller = null;

let stored = null;
try {
  stored = localStorage.getItem(STORAGE_KEY);
} catch {
  // 저장소를 쓸 수 없는 환경
}
const state = parseState(stored);

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    showMessage("이 브라우저에는 저장할 수 없어요. 새로고침하면 내용이 사라져요.");
  }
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

function showTab(name) {
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== name;
  for (const button of document.querySelectorAll("[data-tab]")) {
    if (button.dataset.tab === name) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
  showMessage("");
  window.scrollTo(0, 0);
}

async function api(path, body, loadingText) {
  controller = new AbortController();
  $("#loading-text").textContent = loadingText;
  $("#loading").hidden = false;
  document.querySelector("main").setAttribute("aria-busy", "true");
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error ?? "서버 응답을 읽지 못했어요.");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("취소했어요.");
    if (error instanceof TypeError) throw new Error("서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요.");
    throw error;
  } finally {
    $("#loading").hidden = true;
    document.querySelector("main").removeAttribute("aria-busy");
    controller = null;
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

/** 긴 변을 줄이고 JPEG 로 바꿔요. */
async function prepare(file) {
  const source = await decode(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const canvas = el("canvas", {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  });
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("encode failed");
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return { data: dataUrl.slice(dataUrl.indexOf(",") + 1), mediaType: "image/jpeg", url: URL.createObjectURL(blob) };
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
    state.ingredients = mergeIngredients(state.ingredients, ingredients);
    state.reviewed = false;
    save();
    for (const photo of photos) URL.revokeObjectURL(photo.url);
    photos = [];
    renderPhotos();
    renderIngredients();
    showTab("ingredients");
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

// ---------- 2. 재료 ----------

function changed() {
  state.reviewed = false;
  save();
}

function renderIngredients() {
  const today = localDay();
  const rows = state.ingredients.map((item) => {
    const input = (key, props) =>
      el("input", {
        ...props,
        value: item[key],
        oninput: (event) => {
          item[key] = event.target.value;
          if (key === "name") item.confidence = "high";
          changed();
        },
      });
    return el(
      "li",
      {},
      item.confidence === "low" && el("span", { className: "tag", textContent: "확실하지 않아요" }),
      item.expiry && item.expiry < today && el("span", { className: "tag", textContent: "유통기한 지남 (식단에서 제외)" }),
      el(
        "div",
        { className: "row" },
        input("name", { type: "text", maxLength: 40, ariaLabel: "재료 이름", placeholder: "재료 이름" }),
        input("quantity", { type: "text", maxLength: 30, className: "quantity", ariaLabel: "수량", placeholder: "수량" }),
      ),
      el(
        "div",
        { className: "row" },
        el("label", {}, "유통기한 (선택)", input("expiry", { type: "date" })),
        el("button", {
          type: "button",
          textContent: "삭제",
          onclick: () => {
            state.ingredients = state.ingredients.filter((i) => i !== item);
            changed();
            renderIngredients();
          },
        }),
      ),
    );
  });
  $("#ingredient-list").replaceChildren(...rows);
  $("#ingredient-empty").hidden = rows.length > 0;
}

function confirmIngredients() {
  state.ingredients = state.ingredients.filter((i) => i.name.trim());
  renderIngredients();
  if (state.ingredients.length === 0) return showMessage("재료를 한 개 이상 추가해 주세요.");
  if (state.ingredients.length > 100) return showMessage("재료는 100개까지 가능해요.");
  state.reviewed = true;
  save();
  showTab("conditions");
}

// ---------- 3. 조건 ----------

const form = $("#conditions-form");

function fillConditions() {
  for (const key of Object.keys(DEFAULT_CONDITIONS)) form.elements[key].value = state.conditions[key] ?? "";
}

function readConditions() {
  const value = (key) => form.elements[key].value;
  const number = (key, fallback) => (value(key) === "" ? fallback : Number(value(key)));
  state.conditions = {
    allergies: value("allergies"),
    dislikes: value("dislikes"),
    notes: value("notes"),
    maxMinutes: number("maxMinutes", null),
    days: number("days", DEFAULT_CONDITIONS.days),
    mealsPerDay: number("mealsPerDay", DEFAULT_CONDITIONS.mealsPerDay),
  };
  save();
}

async function generate(event) {
  event.preventDefault();
  readConditions();
  showMessage("");
  if (!state.reviewed || state.ingredients.length === 0) {
    showTab("ingredients");
    return showMessage("먼저 재료 목록을 확인하고 '확인 완료'를 눌러 주세요.");
  }
  try {
    const startDate = localDay();
    const plan = await api(
      "/api/plan",
      {
        startDate,
        ingredients: state.ingredients.map(({ name, quantity, expiry }) => ({ name, quantity, expiry })),
        conditions: state.conditions,
      },
      "식단을 짜고 있어요… 몇 분 걸릴 수 있어요.",
    );
    state.plan = { ...plan, conditions: { allergies: state.conditions.allergies } };
    save();
    renderPlan();
    showTab("plan");
  } catch (error) {
    showMessage(error.message);
  }
}

// ---------- 4. 식단 ----------

function renderMeal(meal) {
  const list = (items) => (items.length ? items.join(", ") : "없음");
  return el(
    "article",
    { className: "meal" },
    el("h4", { textContent: `${meal.slot} · ${meal.name}` }),
    el("p", { className: "meta", textContent: meal.cookMinutes ? `조리 시간 약 ${meal.cookMinutes}분` : "조리 시간 정보 없음" }),
    ...meal.warnings.map((text) => el("p", { className: "warning", textContent: text })),
    el("p", {}, el("strong", { textContent: "사용 재료: " }), list(meal.usedIngredients)),
    el("p", {}, el("strong", { textContent: "사야 할 재료: " }), list(meal.missingIngredients)),
    el("ol", {}, ...meal.steps.map((step) => el("li", { textContent: step }))),
  );
}

function renderPlan() {
  const root = $("#plan");
  const { plan } = state;
  if (!plan) {
    root.replaceChildren(el("p", { className: "hint", textContent: "아직 만든 식단이 없어요." }));
    return;
  }
  const today = localDay();
  const { expired = [], allergens = [] } = plan.excluded ?? {};
  const shopping = [...new Set(plan.days.flatMap((d) => d.meals.flatMap((m) => m.missingIngredients)))];
  const allergies = plan.conditions?.allergies?.trim();
  const note = (className, textContent) => el("p", { className, textContent });
  root.replaceChildren(
    ...[
      allergies && note("warning", `알레르기(${allergies}) 제외로 만든 식단이에요. AI는 틀릴 수 있으니 재료와 가공식품 성분표를 꼭 직접 확인하세요.`),
      plan.days[0]?.date < today && note("warning", "지난 날짜에 만든 식단이에요. 새로 만들어 주세요."),
      allergens.length > 0 && note("hint", `알레르기 때문에 제외한 재료: ${allergens.join(", ")}`),
      expired.length > 0 && note("hint", `유통기한이 지나 제외한 재료: ${expired.join(", ")}`),
      plan.notes && note("hint", plan.notes),
      shopping.length > 0 && note("hint", `장보기 목록: ${shopping.join(", ")}`),
      ...plan.days.flatMap((day) => [el("h3", { textContent: formatDay(day.date, today) }), ...day.meals.map(renderMeal)]),
    ].filter(Boolean),
  );
}

// ---------- 시작 ----------

for (const button of document.querySelectorAll("[data-tab]")) button.onclick = () => showTab(button.dataset.tab);

for (const selector of ["#camera-input", "#file-input"]) {
  $(selector).onchange = async (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    await addFiles(files);
  };
}
$("#recognize").onclick = recognize;
$("#skip-photo").onclick = () => showTab("ingredients");
$("#cancel").onclick = () => controller?.abort();

$("#add-form").onsubmit = (event) => {
  event.preventDefault();
  const name = $("#add-name").value.trim();
  if (!name) return;
  state.ingredients.push(makeIngredient({ name }));
  $("#add-name").value = "";
  showMessage("");
  changed();
  renderIngredients();
};
$("#confirm-ingredients").onclick = confirmIngredients;
$("#clear-ingredients").onclick = () => {
  if (!confirm("재료 목록을 모두 지울까요?")) return;
  state.ingredients = [];
  changed();
  renderIngredients();
};

form.oninput = readConditions;
form.onsubmit = generate;

fillConditions();
renderIngredients();
renderPlan();
showTab(state.plan ? "plan" : state.ingredients.length ? "ingredients" : "photo");

fetch("/api/status")
  .then((response) => response.json())
  .then((status) => {
    maxPhotos = status.maxPhotos;
    $("#max-photos").textContent = String(maxPhotos);
    const banner = $("#banner");
    if (status.mock) banner.textContent = "모의 모드: 결과는 예시 데이터이며 실제 AI를 호출하지 않아요.";
    else if (!status.ready) banner.textContent = "서버에 API 키가 설정되지 않았어요. README를 참고해 주세요.";
    banner.hidden = !banner.textContent;
  })
  .catch(() => showMessage("서버에 연결하지 못했어요."));
