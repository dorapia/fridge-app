import {
  DEFAULT_CONDITIONS,
  STORAGE_KEY,
  encodeWithinLimit,
  formatDay,
  localDay,
  makeIngredient,
  mergeIngredients,
  parseState,
  responseError,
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
    const { ingredients, conditions, reviewed } = state;
    pendingDraft = { id: accountId, revision: ++draftRevision, body: JSON.stringify({ ingredients, conditions, reviewed }) };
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
    await flushDraft();
    const startDate = localDay();
    const allergies = state.conditions.allergies;
    const plan = await api(
      "/api/plan",
      {
        startDate,
        ingredients: state.ingredients.map(({ name, quantity, expiry }) => ({ name, quantity, expiry })),
        conditions: state.conditions,
      },
      "식단을 짜고 있어요… 몇 분 걸릴 수 있어요.",
    );
    state.plan = { ...plan, conditions: { allergies } };
    if (offline) save();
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

// ---------- 화면 연결 ----------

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
  if (state.ingredients.length >= 100) return showMessage("재료는 100개까지 가능해요.");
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

// ---------- 로그인 ----------

const providerNames = { google: "Google", kakao: "카카오", naver: "네이버" };
const statusLabels = { pending: "승인 대기", approved: "승인됨", rejected: "거절됨", blocked: "차단됨" };
const gateMessages = {
  pending: "가입 신청이 접수됐어요. 관리자가 승인하면 사용할 수 있어요.",
  blocked: "이 계정은 차단됐어요. 이용 문의는 관리자에게 해 주세요.",
  rejected: "가입 신청이 거절됐어요. 이용 문의는 관리자에게 해 주세요.",
};

function drawState() {
  fillConditions();
  renderIngredients();
  renderPlan();
  showTab(state.plan ? "plan" : state.ingredients.length ? "ingredients" : "photo");
}

function clearAccount() {
  controller?.abort();
  pendingDraft = null;
  clearTimeout(saveTimer);
  accountId = null;
  offline = false;
  initialized = false;
  state = parseState(null);
  photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  photos = [];
  renderPhotos();
  drawState();
  $("#pending-members").replaceChildren();
  $("#other-members").replaceChildren();
  $("#usage-totals").textContent = "";
}

function showGate(status, message = "") {
  $("#app").hidden = true;
  $("#admin").hidden = true;
  $("#login").hidden = false;
  $("#providers").hidden = status.authenticated || status.locked;
  $("#check-approval").hidden = status.status !== "pending";
  $("#login-heading").textContent = statusLabels[status.status] ?? "소셜 로그인";
  $("#login-message").textContent = message;
  $("#login-message").hidden = !message;
}

function showApp(status) {
  $("#login").hidden = true;
  $("#app").hidden = false;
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
    $("#logout").hidden = !accountId;
    $("#delete-account").hidden = !accountId;
    $("#admin-link").hidden = !status.admin || isAdminPage;
    $("#home-link").hidden = !isAdminPage;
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
    for (const selector of ["#logout", "#delete-account", "#admin-link"]) $(selector).hidden = true;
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

async function endAccount(path) {
  const button = path === "/api/logout" ? $("#logout") : $("#delete-account");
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

$("#logout").onclick = () => endAccount("/api/logout");
$("#delete-account").onclick = () => {
  if (confirm("회원 탈퇴 시 재료, 조건과 마지막 식단을 삭제해요. 탈퇴할까요?")) endAccount("/api/account/delete");
};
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
