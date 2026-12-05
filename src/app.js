import { randomUUID } from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  PLACE_DAYS, SLOTS, findDislikes, joinLists, mealAt, moveMeal, placeSuggestion, replaceMeal, setMeal, shiftDay, warningsFor,
} from "../public/lib.js";
import { MAX_AI_DAILY_LIMIT } from "./accounts.js";
import { findViolations, parseAllergies } from "../public/allergy.js";
import { createPlan, recognizeIngredients } from "./claude.js";
import { daysBetween, localDay, parseDay } from "./dates.js";
import { AppError, toAppError } from "./errors.js";
import { SECURITY_HEADERS } from "./headers.js";
import {
  LIMITS, validateDraft, validateMessage, validateMoveRequest, validatePlaceRequest, validatePlanRequest,
  validateRecognizeRequest, validateSwapRequest,
} from "./validate.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const memberIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// DNS 리바인딩 방지: 알고 있는 호스트 이름으로 온 요청만 받아요.
function isAllowedHost(hostHeader, allowLan) {
  let hostname;
  try {
    hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return true;
  if (!allowLan) return false;
  return net.isIPv4(hostname) || hostname.endsWith(".local") || hostname === os.hostname().toLowerCase();
}

// Origin 이 있으면 접속한 주소와 같아야 해요. (브라우저가 아닌 도구는 Origin 을 보내지 않아요)
function isSameOrigin(req) {
  const { origin, host } = req.headers;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === new URL(`http://${host}`).host;
  } catch {
    return false;
  }
}

/** 오류를 사용자용으로 바꾸고, 서버 문제만 기록해요. 요청 본문(사진, 알레르기 등)은 남기지 않아요. */
function report(error) {
  const appError = toAppError(error);
  if (appError.status >= 500) {
    console.error("[error]", error.name, error.status ?? "", error.code ?? "");
  }
  return appError;
}

/**
 * vercel: Vercel 함수로 실행해요. 로그인과 API는 설정된 운영 주소에서만 작동해요.
 * deadlineMs: 0 이 아니면 이 시간이 지나면 AI 호출을 취소해요
 * heartbeatMs: 오래 걸리는 응답에 이 간격으로 공백을 보내 연결을 유지해요
 */
export function createApp({
  client,
  mock = false,
  offlineMock = false,
  allowLan = false,
  social,
  vercel = false,
  production = vercel,
  deadlineMs = 0,
  heartbeatMs = 10_000,
  now = () => new Date(),
}) {
  const app = express();
  app.disable("x-powered-by");
  const { auth, accounts } = social ?? {};
  const offline = offlineMock && mock && !auth && !production && !vercel && !allowLan;
  const lockedReason = !auth && !offline ? "로그인과 데이터베이스 설정을 완료한 뒤 이용할 수 있어요." : null;

  app.use((req, res, next) => {
    res.set(SECURITY_HEADERS);
    // Vercel 에서는 *.vercel.app 이나 연결한 도메인이 Host 로 와요. 리바인딩 대신 로그인으로 보호해요.
    if (!vercel && !isAllowedHost(req.headers.host ?? "", allowLan)) {
      return res.status(403).json({ error: "허용되지 않은 주소로 접속했어요." });
    }
    next();
  });

  app.get(["/admin", "/privacy", "/join"], (_req, res) => res.sendFile(path.join(publicDir, "index.html")));
  app.use(express.static(publicDir));

  app.use("/auth", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
    if (!auth) throw new AppError(503, lockedReason ?? "오프라인 모드예요.");
    if (req.headers.host !== new URL(auth.origin).host) return res.redirect(303, auth.origin);
    return auth.handle(req, res);
  });

  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (auth && req.headers.host !== new URL(auth.origin).host) {
      throw new AppError(403, "설정된 서비스 주소로 접속해 주세요.");
    }
    if (req.method === "GET" || req.method === "HEAD") return next();
    if (auth ? req.headers.origin !== auth.origin : !isSameOrigin(req)) {
      throw new AppError(403, "다른 사이트에서 온 요청은 받지 않아요.");
    }
    if (!req.is("application/json")) throw new AppError(415, "JSON 형식의 요청만 받아요.");
    next();
  });

  const info = () => ({ mock, ready: Boolean(client), maxPhotos: LIMITS.maxPhotos });
  app.get("/api/status", async (req, res) => {
    if (lockedReason) return res.json({ authRequired: true, authenticated: false, locked: true, error: lockedReason });
    if (offline) return res.json({ authRequired: false, authenticated: true, ...info() });
    const member = await auth.read(req);
    if (!member) return res.json({ authRequired: true, authenticated: false });
    res.json({
      authRequired: true, authenticated: true,
      accountId: member.id, status: member.status, admin: member.admin,
      name: member.name, provider: member.provider,
      ...(member.status === "approved" && { ...info(), ai: await accounts.usage(member) }),
    });
  });

  app.use("/api", async (req, _res, next) => {
    if (lockedReason) throw new AppError(503, lockedReason);
    if (auth) {
      const member = await auth.read(req);
      if (req.path === "/logout" && !member) return next();
      if (!member) throw new AppError(401, "로그인이 필요해요.");
      if (req.get("X-Fridge-Account") !== member.id) throw new AppError(409, "로그인한 계정이 바뀌었어요. 새로고침해 주세요.");
      req.member = member;
    }
    next();
  });

  app.post("/api/logout", async (req, res) => {
    if (req.member) await accounts.logout(req.member.sessionId);
    auth?.clear(res);
    res.json({ ok: true });
  });

  app.post("/api/account/delete", async (req, res) => {
    if (!req.member) throw new AppError(403, "로그인이 필요해요.");
    await accounts.remove(req.member.id);
    auth.clear(res);
    res.json({ ok: true });
  });

  app.use("/api/admin", (req, _res, next) => {
    if (!req.member?.admin) throw new AppError(403, "관리자 계정으로 로그인해 주세요.");
    next();
  });

  app.get("/api/admin", async (req, res) => res.json(await accounts.adminList(req.member.id)));
  app.post("/api/admin/members/:id/ai", express.json({ limit: "2kb" }), async (req, res) => {
    const { id } = req.params;
    const { enabled, dailyLimit } = req.body ?? {};
    if (!memberIdPattern.test(id) || typeof enabled !== "boolean" ||
        (dailyLimit !== null && (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > MAX_AI_DAILY_LIMIT))) {
      throw new AppError(400, "AI 이용 여부와 하루 한도를 확인해 주세요.");
    }
    await accounts.changeAiSettings(id, { enabled, dailyLimit });
    res.json({ ok: true });
  });
  app.post("/api/admin/members/:id", express.json({ limit: "2kb" }), async (req, res) => {
    const { id } = req.params;
    const { action } = req.body ?? {};
    if (!memberIdPattern.test(id) ||
        !["approve", "reject", "block", "delete"].includes(action)) throw new AppError(400, "요청이 올바르지 않아요.");
    if (id.toLowerCase() === req.member.id && action !== "approve") throw new AppError(400, "내 계정은 회원 관리 화면에서 변경할 수 없어요.");
    if (action === "delete") await accounts.remove(id);
    else await accounts.changeStatus(id, action);
    res.json({ ok: true });
  });

  // 저장과 AI API는 매 요청마다 현재 승인 상태를 확인해요.
  app.use("/api", (req, _res, next) => {
    if (auth && req.member.status !== "approved") throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    next();
  });

  app.post("/api/shopping/product", express.json({ limit: "2kb" }), async (req, res) => {
    const { name, preference } = req.body ?? {};
    if (typeof name !== "string" || !["price", "quality", "organic"].includes(preference)) {
      throw new AppError(400, "재료와 검색 조건을 확인해 주세요.");
    }
    const suffix = { price: "", quality: " 프리미엄", organic: " 유기농" }[preference];
    const keyword = name.trim() + suffix;
    if (!name.trim() || keyword.trim().length < 2 || keyword.length > 100) {
      throw new AppError(400, "검색어는 2~100자로 입력해 주세요.");
    }
    const key = process.env.APICK_API_KEY?.trim();
    if (!key) return res.json({ configured: false, product: null });

    const body = new FormData();
    body.set("keyword", keyword);
    let results;
    try {
      const response = await fetch("https://apick.app/rest/coupang_product", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body,
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error("Shopping provider error");
      results = await response.json();
      if (!results?.data || results.error || results.data.error || results.result?.error ||
          results.success === false || results.data.success === false || results.api?.success === false) {
        throw new Error("Shopping provider failed to return results");
      }
    } catch {
      throw new AppError(502, "상품 정보를 불러오지 못했어요.");
    }
    const candidates = (Array.isArray(results.data.candidates) ? results.data.candidates : []).filter((item) =>
      typeof item?.title === "string" && item.title.trim() &&
      typeof item.url === "string" && /^https:\/\/www\.coupang\.com\/vp\/products\/\d+(?:[?#]|$)/i.test(item.url));
    const stockRank = (item) => item.is_in_stock === true ? 0 : item.is_in_stock === false ? 2 : 1;
    const price = (item) => Number.isSafeInteger(item.price_won) && item.price_won > 0 ? item.price_won : null;
    candidates.sort((a, b) => stockRank(a) - stockRank(b) ||
      (preference === "price" ? (price(a) ?? Infinity) - (price(b) ?? Infinity) : 0));
    const item = candidates[0];
    return res.json({
      configured: true,
      product: item ? {
        name: item.title,
        url: item.url,
        price: price(item),
        inStock: typeof item.is_in_stock === "boolean" ? item.is_in_stock : null,
      } : null,
    });
  });

  app.get("/api/state", async (req, res) => {
    if (!req.member) throw new AppError(404, "없는 주소예요.");
    res.json(await accounts.draft(req.member.id));
  });

  app.post("/api/state", express.json({ limit: LIMITS.planBody }), async (req, res) => {
    if (!req.member) throw new AppError(404, "없는 주소예요.");
    await accounts.saveDraft(req.member.id, validateDraft(req.body));
    res.json({ ok: true });
  });

  const attempt = (req) => req.member ? () => accounts.reserve(req.member, mock) : undefined;

  const requireClient = (_req, _res, next) => {
    if (!client) {
      return next(new AppError(503, "서버에 ANTHROPIC_API_KEY 가 설정되지 않았어요. 환경 변수를 확인한 뒤 서버를 다시 시작(배포)해 주세요."));
    }
    next();
  };

  /**
   * AI 호출 결과를 보내요. 브라우저가 연결을 끊거나 제한 시간이 지나면 호출을 취소해요.
   * 오래 걸리면 휴대폰 브라우저가 끊지 않도록 JSON 앞에 공백을 흘려보내요.
   * 그 뒤에 난 오류는 상태 코드를 바꿀 수 없어서 200 + { error } 로 알려요.
   */
  const sendResult = async (res, work) => {
    const closed = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) closed.abort();
    });
    const deadline = deadlineMs ? AbortSignal.timeout(deadlineMs) : null;
    const signal = deadline ? AbortSignal.any([closed.signal, deadline]) : closed.signal;
    const heartbeat = setInterval(() => {
      if (res.destroyed) return;
      if (!res.headersSent) res.status(200).type("application/json");
      res.write(" ");
    }, heartbeatMs);

    try {
      const result = await work(signal);
      clearInterval(heartbeat);
      if (res.headersSent) res.end(JSON.stringify(result));
      else res.json(result);
    } catch (error) {
      clearInterval(heartbeat);
      const failure = deadline?.aborted
        ? new AppError(504, "AI 응답이 너무 오래 걸려 중단했어요. 일수나 끼니 수를 줄여 다시 시도해 주세요.")
        : error;
      if (!res.headersSent) throw failure;
      const appError = report(failure);
      if (!res.destroyed) res.end(JSON.stringify({ error: appError.message }));
    }
  };

  app.post("/api/recognize", requireClient, express.json({ limit: LIMITS.recognizeBody }), async (req, res) => {
    const { images } = validateRecognizeRequest(req.body);
    await sendResult(res, (signal) => recognizeIngredients(client, images, { signal, beforeAttempt: attempt(req) }));
  });

  /**
   * 계정에 저장된 식사 조건을 더하고, 인원수를 정해요.
   * 공유 그룹에서 2인분 이상이면 함께 먹는 것으로 보고 모든 멤버의 알레르기·싫어하는 음식을 적용해요.
   */
  const dining = async (req, conditions) => {
    if (!req.member) return { ...conditions, servings: conditions.servings ?? 1 };
    const saved = (await accounts.draft(req.member.id)).conditions ?? {};
    const diners = await accounts.share.diners(req.member.id);
    const servings = conditions.servings ?? Math.max(1, diners.length);
    const others = diners.length > 1 && servings > 1 ? diners.filter((person) => person.id !== req.member.id) : [];
    return {
      ...conditions, servings,
      allergies: joinLists(saved.allergies, conditions.allergies, ...others.map((person) => person.allergies)),
      dislikes: joinLists(saved.dislikes, conditions.dislikes, ...others.map((person) => person.dislikes)),
    };
  };

  app.post("/api/plan", requireClient, express.json({ limit: LIMITS.planBody }), async (req, res) => {
    const input = validatePlanRequest(req.body, now());
    input.conditions = await dining(req, input.conditions);
    const asSuggestion = req.body.suggestion === true;
    if (asSuggestion && (input.conditions.days !== 1 || input.conditions.mealsPerDay !== 1)) {
      throw new AppError(400, "추천은 한 끼만 받을 수 있어요.");
    }
    await sendResult(res, async (signal) => {
      const plan = await createPlan(client, input, { signal, beforeAttempt: attempt(req) });
      signal.throwIfAborted();
      const conditions = { allergies: input.conditions.allergies };
      if (!asSuggestion) {
        if (req.member) await accounts.savePlan(req.member.id, { ...plan, conditions });
        return plan;
      }
      const { date, meals: [meal] } = plan.days[0];
      const suggestion = { id: randomUUID(), date, meal, notes: plan.notes, excluded: plan.excluded, conditions };
      if (req.member) await accounts.saveSuggestion(req.member.id, suggestion);
      return { suggestion };
    });
  });

  // 추천을 고른 자리에 넣어요. AI 를 호출하지 않아요.
  app.post("/api/plan/place", express.json({ limit: "2kb" }), async (req, res) => {
    if (!req.member) throw new AppError(404, "없는 주소예요.");
    const request = validatePlaceRequest(req.body, now());
    const plan = await accounts.changePlan(req.member.id, ({ draft, plan: saved }) => {
      const suggestion = saved?.suggestion;
      if (suggestion?.id !== request.id) throw new AppError(409, "추천이 바뀌었어요. 새로고침해 주세요.");
      const allergies = [draft.conditions?.allergies, request.allergies].filter(Boolean).join(", ");
      if (findViolations([{ meals: [suggestion.meal] }], parseAllergies(allergies)).length) {
        throw new AppError(409, "알레르기 식품이 포함된 것으로 보여 넣지 않았어요. 다시 추천받아 주세요.");
      }
      try {
        return placeSuggestion(saved, suggestion, { ...request, allergies, ingredients: draft.ingredients ?? [] });
      } catch (error) {
        throw new AppError(409, error.message);
      }
    });
    res.json({ plan });
  });

  // 메뉴를 같은 끼니의 다른 날짜로 옮겨요. 식단을 만든 사람만 옮길 수 있어요.
  app.post("/api/plan/move", express.json({ limit: "2kb" }), async (req, res) => {
    if (!req.member) throw new AppError(404, "없는 주소예요.");
    const { fromDate, slot, toDate, today, name } = validateMoveRequest(req.body, now());
    const plan = await accounts.changePlan(req.member.id, ({ draft, plan: saved }) => {
      if (mealAt(saved, fromDate, slot)?.name !== name) throw new AppError(409, "식단이 바뀌었어요. 새로고침해 주세요.");
      try {
        return moveMeal(saved, { fromDate, slot, toDate, today, ingredients: draft.ingredients ?? [] });
      } catch (error) {
        throw new AppError(409, error.message);
      }
    });
    const { suggestion: _, ...rest } = plan;
    res.json({ plan: rest });
  });

  // ---------- 공유 ----------

  app.use("/api/share", (req, _res, next) => {
    if (!req.member) throw new AppError(404, "공유는 로그인해서 쓸 수 있어요.");
    next();
  });
  const share = () => accounts.share;
  const ownerOnly = async (req) => {
    const { role } = await share().membership(req.member.id);
    if (role === "member") throw new AppError(403, "공유 설정은 초대한 사람만 바꿀 수 있어요.");
  };
  const tokenOf = (body) => (typeof body?.token === "string" ? body.token : "");

  app.get("/api/share", async (req, res) => res.json(await share().overview(req.member.id)));

  app.post("/api/share/settings", express.json({ limit: "1kb" }), async (req, res) => {
    const { fridge, plan } = req.body ?? {};
    if (typeof fridge !== "boolean" || typeof plan !== "boolean") throw new AppError(400, "공유 범위를 확인해 주세요.");
    await ownerOnly(req);
    await share().settings(req.member.id, { fridge, plan });
    res.json({ ok: true });
  });

  app.post("/api/share/invite", express.json({ limit: "1kb" }), async (req, res) => {
    const { token, expiresAt } = await share().createInvite(req.member.id);
    const origin = auth?.origin ?? `${req.protocol}://${req.headers.host}`;
    // 토큰은 주소의 # 뒤에 둬서 서버 로그와 Referer 로 가지 않게 해요.
    res.json({ url: `${origin}/join#${token}`, expiresAt });
  });

  app.post("/api/share/invite/cancel", express.json({ limit: "1kb" }), async (req, res) => {
    await ownerOnly(req);
    await share().cancelInvite(req.member.id);
    res.json({ ok: true });
  });

  app.post("/api/share/invite/preview", express.json({ limit: "1kb" }), async (req, res) => {
    res.json(await share().previewInvite(req.member.id, tokenOf(req.body)));
  });

  app.post("/api/share/invite/accept", express.json({ limit: "1kb" }), async (req, res) => {
    res.json(await share().acceptInvite(req.member.id, tokenOf(req.body)));
  });

  app.post("/api/share/leave", express.json({ limit: "1kb" }), async (req, res) => {
    await share().leave(req.member.id);
    res.json({ ok: true });
  });

  app.post("/api/share/members/:id/remove", express.json({ limit: "1kb" }), async (req, res) => {
    if (!memberIdPattern.test(req.params.id)) throw new AppError(400, "요청이 올바르지 않아요.");
    await ownerOnly(req);
    await share().removeMember(req.member.id, req.params.id.toLowerCase());
    res.json({ ok: true });
  });

  app.get("/api/share/view", async (req, res) => res.json(await share().sharedView(req.member.id)));

  app.get("/api/share/messages", async (req, res) => res.json({ messages: await share().messages(req.member.id) }));

  /** 채팅에 붙일 메뉴는 서버에 저장된 내 추천이나 내 식단에서 가져와요. */
  const snapshot = (meal, allergies) => ({
    name: meal.name, slot: meal.slot ?? "", cookMinutes: meal.cookMinutes ?? null, kcal: meal.kcal ?? null,
    nutrition: meal.nutrition ?? null, servings: meal.servings ?? null,
    usedIngredients: meal.usedIngredients ?? [], missingIngredients: meal.missingIngredients ?? [],
    steps: meal.steps ?? [], amounts: meal.amounts ?? [], allergies: allergies ?? meal.allergies ?? "",
  });

  app.post("/api/share/messages", express.json({ limit: "2kb" }), async (req, res) => {
    const { text, attach } = validateMessage(req.body, now());
    let meal = null;
    if (attach) {
      const saved = await accounts.draft(req.member.id);
      if (attach.source === "suggestion") {
        const suggestion = saved.plan?.suggestion;
        if (!suggestion || suggestion.id !== attach.id || suggestion.date < attach.today) {
          throw new AppError(409, "추천이 바뀌었어요. 새로고침해 주세요.");
        }
        meal = snapshot({ ...suggestion.meal, ...(attach.servings && { servings: attach.servings }) }, suggestion.conditions?.allergies);
      } else {
        const found = mealAt(saved.plan, attach.date, attach.slot);
        if (!found) throw new AppError(409, "식단이 바뀌었어요. 새로고침해 주세요.");
        meal = snapshot(found);
      }
    }
    const id = await share().postMessage(req.member.id, { body: text, meal });
    res.json({ id });
  });

  const messageId = (value) => {
    if (!/^[1-9]\d{0,17}$/.test(value)) throw new AppError(400, "요청이 올바르지 않아요.");
    return value;
  };

  app.post("/api/share/messages/:id/like", express.json({ limit: "1kb" }), async (req, res) => {
    if (typeof req.body?.liked !== "boolean") throw new AppError(400, "요청이 올바르지 않아요.");
    await share().like(req.member.id, messageId(req.params.id), req.body.liked);
    res.json({ ok: true });
  });

  // "함께 먹을 메뉴로 정하기": 공유 식단의 그 칸만 바꿔요.
  app.post("/api/share/messages/:id/choose", express.json({ limit: "1kb" }), async (req, res) => {
    const { date, slot, today } = req.body ?? {};
    if (parseDay(today) === null || Math.abs(daysBetween(localDay(now()), today)) > 2 || parseDay(date) === null ||
        date < today || date > shiftDay(today, PLACE_DAYS - 1) || !SLOTS.includes(slot)) {
      throw new AppError(400, "날짜와 끼니를 확인해 주세요. 오늘부터 7일 안에서 고를 수 있어요.");
    }
    const { role, ownerId, plan: planShared, meal } = await share().attachedMeal(req.member.id, messageId(req.params.id));
    if (role === "member" && !planShared) throw new AppError(403, "식단 공유가 꺼져 있어 정할 수 없어요.");
    const diners = await share().diners(req.member.id);
    const allergies = joinLists(...diners.map((person) => person.allergies));
    const blocked = findViolations([{ meals: [meal] }], parseAllergies(allergies));
    if (blocked.length) throw new AppError(409, `멤버의 알레르기 식품(${blocked.join(", ")})이 들어 있는 것으로 보여 정하지 않았어요.`);
    const disliked = findDislikes(meal, joinLists(...diners.map((person) => person.dislikes)));
    if (disliked.length) throw new AppError(409, `멤버가 싫어하는 음식(${disliked.join(", ")})이 들어 있어 정하지 않았어요.`);
    await accounts.changePlan(ownerId, ({ draft, plan }) => setMeal(plan, date, slot, {
      ...meal, warnings: warningsFor({ ...meal, warnings: [] }, date, draft.ingredients ?? []), allergies: meal.allergies ?? "",
    }));
    res.json({ ok: true, date, slot });
  });

  // 한 끼만 다시 만들어요. 만들지 못했거나 검사에 걸리면 저장된 식단은 그대로예요.
  app.post("/api/plan/swap", requireClient, express.json({ limit: LIMITS.planBody }), async (req, res) => {
    const { date, slot, current, ...input } = validateSwapRequest(req.body, now());
    const today = input.startDate;
    // 계정에 저장된 것과 요청의 값을 모두 적용해요.
    const join = (...values) => [...new Set(values.filter(Boolean))].join(", ");
    const unchanged = (plan) => {
      if (mealAt(plan, date, slot)?.name !== current) throw new AppError(409, "식단이 바뀌었어요. 새로고침해 주세요.");
    };
    const saved = req.member && await accounts.draft(req.member.id);
    if (saved) unchanged(saved.plan);
    const allergies = join(saved?.conditions?.allergies, input.conditions.allergies);
    const conditions = { ...input.conditions, allergies, dislikes: join(saved?.conditions?.dislikes, input.conditions.dislikes) };
    const avoid = [...new Set([current, ...(saved?.plan.days.flatMap((day) => day.meals.map((m) => m.name)) ?? [])])];

    await sendResult(res, async (signal) => {
      const made = await createPlan(client, { ...input, conditions, only: { date, slot, avoid } },
        { signal, beforeAttempt: attempt(req) });
      signal.throwIfAborted();
      const [meal] = made.days[0].meals;
      if (meal.name.replace(/\s/g, "") === current.replace(/\s/g, "")) {
        throw new AppError(502, "같은 메뉴가 다시 나왔어요. 다시 시도해 주세요.");
      }
      if (!req.member) return { meal, allergies };
      const plan = await accounts.changePlan(req.member.id, ({ draft, plan: latest }) => {
        // 기다리는 동안 자리나 알레르기가 바뀌었을 수 있어요.
        unchanged(latest);
        if (findViolations([{ meals: [meal] }], parseAllergies(join(draft.conditions?.allergies, allergies))).length) {
          throw new AppError(409, "알레르기 설정이 바뀌어 넣지 않았어요. 다시 시도해 주세요.");
        }
        return replaceMeal(latest, { date, slot, today, meal, allergies });
      });
      const { suggestion: _, ...rest } = plan;
      return { plan: rest };
    });
  });

  app.use("/api", (_req, _res, next) => next(new AppError(404, "없는 주소예요.")));

  app.use((error, _req, res, _next) => {
    const appError = report(error);
    if (!res.headersSent && !res.destroyed) res.status(appError.status).json({ error: appError.message });
  });

  return app;
}
