import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createPlan, recognizeIngredients } from "./claude.js";
import { AppError, toAppError } from "./errors.js";
import { LIMITS, validatePlanRequest, validateRecognizeRequest } from "./validate.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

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

export function createApp({ client, mock = false, allowLan = false, now = () => new Date() }) {
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    if (!isAllowedHost(req.headers.host ?? "", allowLan)) {
      return res.status(403).json({ error: "허용되지 않은 주소로 접속했어요." });
    }
    res.set({
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });

  app.use(express.static(publicDir));

  app.get("/api/status", (_req, res) => {
    res.json({ mock, ready: Boolean(client), maxPhotos: LIMITS.maxPhotos });
  });

  // JSON 만 받아요. (다른 웹사이트가 단순 폼 요청으로 크레딧을 쓰지 못하게)
  const requireJson = (req, _res, next) => {
    if (!req.is("application/json")) return next(new AppError(415, "JSON 형식의 요청만 받아요."));
    if (!client) {
      return next(new AppError(503, "서버에 ANTHROPIC_API_KEY 가 설정되지 않았어요. .env 파일을 확인한 뒤 서버를 다시 시작해 주세요."));
    }
    next();
  };

  // 브라우저가 연결을 끊으면 API 호출도 취소해요.
  const abortOnClose = (res) => {
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    return controller.signal;
  };

  app.post("/api/recognize", requireJson, express.json({ limit: LIMITS.recognizeBody }), async (req, res) => {
    const { images } = validateRecognizeRequest(req.body);
    const signal = abortOnClose(res);
    res.json(await recognizeIngredients(client, images, { signal }));
  });

  app.post("/api/plan", requireJson, express.json({ limit: LIMITS.planBody }), async (req, res) => {
    const input = validatePlanRequest(req.body, now());
    const signal = abortOnClose(res);
    res.json(await createPlan(client, input, { signal }));
  });

  app.use("/api", (_req, _res, next) => next(new AppError(404, "없는 주소예요.")));

  app.use((error, _req, res, _next) => {
    const appError = toAppError(error);
    // 요청 본문(사진, 알레르기 등)은 로그에 남기지 않아요.
    if (appError.status >= 500) {
      console.error(`[error] ${error.name}: ${error.status ?? ""} ${error.requestID ?? ""} ${error.message}`);
    }
    if (!res.headersSent && !res.destroyed) res.status(appError.status).json({ error: appError.message });
  });

  return app;
}
