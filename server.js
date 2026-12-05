import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "./src/app.js";
import { createMockClient } from "./src/mock.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// .env 는 선택 사항. 이미 설정된 환경 변수가 우선해요.
try {
  process.loadEnvFile(path.join(here, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const mock = process.env.MOCK_AI === "1";
const allowLan = process.env.ALLOW_LAN === "1";
const port = Number(process.env.PORT) || 3000;
const host = allowLan ? "0.0.0.0" : "127.0.0.1";
const apiKey = process.env.ANTHROPIC_API_KEY?.trim();

let client = null;
if (mock) client = createMockClient();
else if (apiKey) client = new Anthropic({ apiKey });

const app = createApp({ client, mock, allowLan });

app.listen(port, host, (error) => {
  if (error) {
    console.error(`서버를 시작하지 못했어요: ${error.message}`);
    process.exit(1);
  }
  console.log(`냉털 서버: http://localhost:${port}`);
  if (mock) console.log("모의(MOCK) 모드: 실제 API를 호출하지 않아요.");
  else if (!client) console.log("ANTHROPIC_API_KEY 가 없어요. .env 를 설정하거나 `npm run mock` 으로 실행하세요.");
  if (allowLan) {
    console.log("LAN 접속 허용됨: 같은 네트워크의 누구나 API 크레딧을 쓸 수 있어요.");
    for (const list of Object.values(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === "IPv4" && !net.internal) console.log(`  휴대폰: http://${net.address}:${port}`);
      }
    }
  }
});
