# 냉털

냉장고 사진에서 재료를 찾고, 확인한 재료와 식사 조건으로 날짜별 식단을 만드는 앱이에요.

## 로컬 실행

Node.js 22 이상이 필요해요.

```bash
npm ci
npm run mock
npm test
```

`npm run mock`은 `http://localhost:3000`에서 로그인 없이 예시 데이터를 사용해요. 기존 `.env`를 읽지 않고 이 모드에서만 브라우저의 localStorage를 사용해요. 소셜 로그인 모드의 계정으로 기존 브라우저 데이터를 가져오지는 않아요. Vercel, 운영 환경, LAN에서는 오프라인 모드가 열리지 않아요.

소셜 로그인까지 점검하려면 `.env.example`을 `.env`로 복사해 아래 설정을 마친 뒤 `MOCK_AI=1 npm start`를 실행하세요. 소셜 로그인과 DB는 연결하고 AI는 예시 응답을 돌려줘요. `npm test`는 PGlite의 PostgreSQL 엔진, 모의 OAuth 응답, 로컬 가짜 Anthropic API를 사용해요.

## Supabase 데이터베이스

1. 전용 프로젝트 **`xpvgdltrbvyzjfyxnyjn` (서울)** 에 [마이그레이션](supabase/migrations/20261204000000_fridge_social.sql)을 적용하세요. 스키마 `fridge_private`는 서버 전용이에요. Supabase의 Data API에 노출하지 마세요. Supabase Auth 대신 Auth.js가 세 제공자의 로그인 콜백을 처리하고, Supabase는 앱 데이터와 사용량을 저장해요. [Supabase 연결 가이드](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Auth.js OAuth 가이드](https://authjs.dev/getting-started/authentication/oauth)
2. 마이그레이션을 적용한 역할로 다음 SQL을 실행하고, `psql`의 `\password fridge_app` 또는 비밀번호가 기록되지 않는 운영 절차로 이 전용 역할의 비밀번호를 설정하세요.

   ```sql
   create role fridge_app login;
   grant usage on schema fridge_private to fridge_app;
   grant select, insert, update, delete on fridge_private.members, fridge_private.sessions to fridge_app;
   grant select, insert, update on fridge_private.global_usage to fridge_app;
   grant select, insert, update, delete on fridge_private.member_usage to fridge_app;
   grant execute on function fridge_private.reserve_attempt(uuid, integer, integer) to fridge_app;
   ```

3. 프로젝트의 **Connect → Transaction pooler**에 표시되는 호스트를 사용하세요. URL 형식은 `postgresql://fridge_app.xpvgdltrbvyzjfyxnyjn:<URL_인코딩된_DB_비밀번호>@<Connect_화면의_호스트>:6543/postgres`예요. 연결 문자열에서 `sslmode` 등 SSL 쿼리 옵션을 빼세요. 앱은 원격 연결에서 TLS 인증서와 호스트를 검증해요. 해당 엔드포인트에 별도 CA가 필요하면 `FRIDGE_DATABASE_CA`에 전체 PEM을 설정하세요. [Supabase SSL 안내](https://supabase.com/docs/guides/platform/ssl-enforcement) · [node-postgres SSL 설정](https://node-postgres.com/features/ssl)
4. 오래된 가명 사용량은 AI 사용량을 새로 기록할 때 정리해요. 이용이 없는 날에도 정리하려면 Supabase Cron에서 매일 한국 시간 자정 이후 아래 SQL을 실행하도록 등록하세요. [Supabase Cron 안내](https://supabase.com/docs/guides/cron)

   ```sql
   delete from fridge_private.member_usage
    where day < (statement_timestamp() at time zone 'Asia/Seoul')::date;
   delete from fridge_private.sessions where expires_at <= now();
   ```

## 소셜 로그인 설정

`APP_ORIGIN`에는 사용자가 실제로 접속할 고정 주소를 입력하세요. 예시는 운영 `https://fridge.example.com`, 로컬 `http://localhost:3000`이에요. 끝에 슬래시를 붙이지 마세요. 로컬 콜백을 등록했다면 브라우저도 `localhost`로 접속하세요. Supabase 프로젝트 URL은 데이터베이스 설정에만 쓰여요.

| 제공자 | 운영 콜백 | 로컬 콜백 | 사용 권한 |
| --- | --- | --- | --- |
| Google | `https://fridge.example.com/auth/callback/google` | `http://localhost:3000/auth/callback/google` | `openid email profile` |
| 카카오 | `https://fridge.example.com/auth/callback/kakao` | `http://localhost:3000/auth/callback/kakao` | `profile_nickname` |
| 네이버 | `https://fridge.example.com/auth/callback/naver` | `http://localhost:3000/auth/callback/naver` | 콘솔의 회원이름 대신 **별명** 제공 항목. OAuth의 `scope` 값은 비워요. |

- **Google**에서 OAuth 클라이언트를 **웹 애플리케이션**으로 만들고 승인된 리디렉션 URI에 콜백을 입력하세요. 외부 앱의 Testing은 대체로 등록된 테스터 100명까지이며, 이 앱처럼 기본 로그인 범위만 쓰는 경우 Google의 예외가 적용돼요. Workspace 정책과 브랜드 또는 검증 요건은 프로젝트에서 확인하세요. [Google 웹 서버 OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Google 사용자 유형과 테스트 제한](https://support.google.com/cloud/answer/15549945)
- **카카오**에서 카카오 로그인을 활성화하고 리다이렉트 URI를 등록하세요. REST API 키와 활성화된 카카오 로그인 Client Secret을 사용하고, 동의항목에서 닉네임을 설정하세요. 사용자 탈퇴와 관리자 삭제에서 연결 해제를 호출하므로 서버 환경에 서비스 앱 어드민 키도 필요해요. 테스트 앱은 팀원 계정으로만 로그인할 수 있어요. 정식 앱의 권한과 로그인 버튼 표시를 별도로 확인하세요. [카카오 로그인 설정](https://developers.kakao.com/docs/ko/kakaologin/prerequisite) · [카카오 연결 해제](https://developers.kakao.com/docs/ko/kakaologin/rest-api#unlink) · [카카오 테스트 앱 오류](https://developers.kakao.com/docs/en/kakaologin/trouble-shooting)
- **네이버**에서 네이버 로그인 API를 추가하고 PC 웹 환경의 서비스 URL과 콜백 URL을 등록하세요. 제공 정보는 별명만 사용해요. 검수 전에는 등록된 테스터와 관리자만 로그인할 수 있어요. 공개 전 로고, 버튼, 서비스와 개인정보 안내, 로그인부터 승인까지의 테스트 방법을 포함해 사전 검수를 신청하세요. [네이버 개발 가이드](https://developers.naver.com/docs/login/devguide/devguide.md) · [네이버 사전 검수](https://developers.naver.com/docs/login/verify/verify.md) · [네이버 버튼 가이드](https://developers.naver.com/docs/login/bi/bi.md)

## 환경 변수와 Vercel

Vercel 프로젝트의 Framework Preset은 **Express**예요. 설정은 **Settings → Environment Variables**의 Production에 넣고 비밀 값은 Sensitive로 지정하세요. Preview에서 로그인 테스트를 하려면 별도 고정 주소와 콜백, 별도 데이터베이스와 환경 변수를 설정하세요. 임시 배포 URL은 운영 OAuth 콜백에 등록하지 마세요.

| 환경 변수 | 값 |
| --- | --- |
| `APP_ORIGIN` | 운영의 고정 HTTPS 주소 |
| `AUTH_SECRET` | 32자 이상의 무작위 값. 바꾸면 기존 세션 쿠키를 사용할 수 없어요. |
| `IDENTITY_HASH_SECRET` | 위 값과 다른 32자 이상의 무작위 값. 회원 식별 및 연결 해제 데이터에 사용하므로 환경 내에서 계속 같은 값을 써야 해요. |
| `ADMIN_EMAIL` | 관리자용으로 사용할 Google 계정의 검증된 이메일 |
| `FRIDGE_DATABASE_URL` | Supabase 전용 역할의 풀러 접속 URL |
| `FRIDGE_DATABASE_CA` | 필요한 경우 DB CA의 PEM 전체 |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | Google 웹 OAuth 클라이언트 ID와 Secret |
| `AUTH_KAKAO_ID` / `AUTH_KAKAO_SECRET` | 카카오 REST API 키와 로그인 Client Secret |
| `AUTH_KAKAO_ADMIN_KEY` | 연결 해제 권한을 가진 카카오 서비스 앱 어드민 키 |
| `AUTH_NAVER_ID` / `AUTH_NAVER_SECRET` | 네이버 로그인 Client ID와 Client Secret |
| `ANTHROPIC_API_KEY` | 실제 AI 기능을 사용할 때 필요해요. |
| `MOCK_AI` | 선택. `1`이면 로그인과 승인은 그대로 적용하고 AI만 예시로 응답해요. |
| `AI_USER_DAILY_LIMIT` / `AI_GLOBAL_DAILY_LIMIT` | 선택. 양의 정수. 기본 개인 5회와 전체 50회예요. |

두 무작위 값은 `openssl rand -hex 32`를 각각 실행해서 만들어 주세요. 기존 Vercel의 `APP_PASSWORD` 및 `/api/login` 전용 방화벽 규칙은 새 로그인에 사용되지 않아요. OAuth 또는 DB 설정이 없으면 운영 기능은 잠겨요. [Vercel 환경 변수](https://vercel.com/docs/environment-variables)

Vercel의 함수 실행 한도는 `vercel.json`에서 300초로 설정해요. 서버는 먼저 285초에 AI 호출을 중단하며, 기다리는 동안 10초마다 응답 연결을 유지해요. 사진은 함수 요청 본문 한도를 고려해 장당 base64 800,000자 이하로 최대 5장까지 전송해요.

## 승인과 데이터

- 첫 로그인은 모두 승인 대기예요. 관리자는 설정된 주소를 Google이 검증한 로그인 세션으로 접속하고 **회원 관리**에서 본인과 다른 회원을 승인할 수 있어요. 카카오 또는 네이버에서 받은 같은 이메일은 관리자 권한을 부여하지 않아요.
- 회원 관리에서 대기·가입 목록과 한국 시간 기준 개인의 오늘 사용량, 서비스 전체의 오늘 및 누적 사용량을 볼 수 있어요. 차단한 회원은 기존 세션으로도 앱을 사용할 수 없어요. 차단 상태를 유지하려면 계정을 삭제하는 대신 차단하세요. 삭제 후 재가입은 승인 대기부터 시작해요.
- 사진 인식과 식단 생성의 Anthropic API 요청 각각 한 회를 차감해요. 알레르기 검사 재요청과 이미 시작한 뒤 오류·취소된 요청도 사용량에 포함돼요. SDK 자동 재시도와 Anthropic 서버측 모델 대체는 꺼져 있어요. 같은 제공자의 같은 계정으로 탈퇴 당일에 재가입하면 그날의 사용량은 이어져요. 하루 경계는 한국 시간 자정이에요.
- 재료, 식단 조건, 마지막 식단은 로그인한 계정에 저장해요. 사진은 Anthropic으로 전송하며 냉털에 저장하지 않아요. HEIC가 안 열리면 JPG나 PNG를 사용하세요. [Anthropic 개인정보 안내](https://privacy.anthropic.com/)
- 알레르기를 쉼표로 구분해 주세요. 앱에서 제외를 요청하고 한 번 더 검사하지만 식재료와 성분표는 직접 확인해야 해요. 유통기한이 지난 재료는 식단 생성에서 제외하고, 물·소금·후추·설탕·식용유는 집에 있다고 가정해요.
- 카카오와 네이버의 회원 탈퇴 또는 관리자 삭제에는 제공자 연결 해제가 포함돼요. 제공자가 일시적으로 실패하면 삭제 요청을 다시 시도할 수 있어요. 서비스 밖에서 사용자가 직접 연결을 해제할 때의 공급자 웹훅은 이 버전에 없어요. 공개 검수 전 `/privacy`의 운영자 연락처와 실제 보관·처리 정책, 로그인 버튼 표시를 검토하세요.
