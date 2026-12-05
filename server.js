import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "./src/app.js";
import { configureSocial } from "./src/auth.js";
import { createMockClient } from "./src/mock.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const offlineMock = process.argv.includes("--offline-mock");
// 오프라인 모드는 기존 .env 없이 실행해요.
if (!offlineMock) {
  try {
    process.loadEnvFile(path.join(here, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const mock = offlineMock || process.env.MOCK_AI === "1";
const allowLan = process.env.ALLOW_LAN === "1";
const port = Number(process.env.PORT) || 3000;
const host = allowLan ? "0.0.0.0" : "127.0.0.1";
const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
const production = process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
const social = !offlineMock ? configureSocial(process.env, { secure: production }) : null;

let client = null;
if (mock) client = createMockClient();
else if (apiKey) client = new Anthropic({ apiKey });

const app = createApp({ client, mock, allowLan, social, production, offlineMock });

app.listen(port, host, (error) => {
  if (error) {
    console.error(`서버를 시작하지 못했어요: ${error.message}`);
    process.exit(1);
  }
  console.log(`집밥노트 서버: http://localhost:${port}`);
  if (mock) console.log("모의(MOCK) 모드: 실제 API를 호출하지 않아요.");
  else if (!client) console.log("ANTHROPIC_API_KEY 가 없어요. .env 를 설정하거나 `npm run mock` 으로 실행하세요.");
  if (allowLan) {
    console.log("LAN 접속 허용됨: http 라서 암호화되지 않아요. 믿을 수 있는 와이파이에서만 쓰세요.");
    for (const list of Object.values(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === "IPv4" && !net.internal) console.log(`  휴대폰: http://${net.address}:${port}`);
      }
    }
  }
});
