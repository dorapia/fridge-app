// Vercel 전용 진입점. 로컬에서는 server.js 를 써요. (npm start)
// Vercel 은 express 를 불러오고 앱을 default export 하는 루트 파일을 함수로 만들어요.
import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { configureSocial } from "./src/auth.js";
import { createApp } from "./src/app.js";
import { createMockClient } from "./src/mock.js";

const mock = process.env.MOCK_AI === "1";
const apiKey = process.env.ANTHROPIC_API_KEY?.trim();

let client = null;
if (mock) client = createMockClient();
else if (apiKey) client = new Anthropic({ apiKey });

const app = express();
app.disable("x-powered-by");
app.use(
  createApp({
    client,
    mock,
    social: configureSocial(process.env, { secure: true }) ?? undefined,
    // 환경 변수에 기대지 않고 항상 운영 모드로 실행해요.
    vercel: true,
    // vercel.json 의 maxDuration(300초)보다 먼저 끊어서 안내 문구를 보여줘요.
    deadlineMs: 285_000,
  }),
);

export default app;
