# 집밥노트

냉장고 재료를 정리하고, 확인한 재료와 식사 조건으로 날짜별 식단을 만들어 가족·친구와 함께 보는 앱이에요. (예전 이름: 냉털. 저장소·도메인·DB 이름은 그대로예요.)

## 로컬 실행

Node.js 22 이상이 필요해요.

```bash
npm ci
npm run mock
npm test
```

`npm run mock`은 `http://localhost:3000`에서 로그인 없이 예시 데이터를 사용해요. 기존 `.env`를 읽지 않고 이 모드에서만 브라우저의 localStorage를 사용해요. 소셜 로그인 모드의 계정으로 기존 브라우저 데이터를 가져오지는 않아요. Vercel, 운영 환경, LAN에서는 오프라인 모드가 열리지 않아요.

소셜 로그인까지 점검하려면 `.env.example`을 `.env`로 복사해 아래 설정을 마친 뒤 `MOCK_AI=1 npm start`를 실행하세요. 소셜 로그인과 DB는 연결하고 AI는 예시 응답을 돌려줘요. `npm test`는 PGlite의 PostgreSQL 엔진, 모의 OAuth 응답, 로컬 가짜 Anthropic API를 사용해요.

## 화면

휴대폰 폭(최소 320px)을 기준으로 상단 **메뉴** 버튼에서 **냉장고 / 식단 / 장보기 / 채팅 / 마이**로 이동해요.

- 냉장고: 재료를 유통기한이 이른 순으로 표(✓ / 재료 / 수량 / 기한 / 수정)로 보여줘요. 행이나 **수정**을 누르면 그 행 아래에서 이름·수량·기한을 고치고 **적용**을 눌러야 바뀌어요. 전체 선택·선택 삭제는 삭제 전에 한 번 더 물어요. 목록을 확인해야 식단을 만들 수 있고, 확인한 뒤 유통기한만 고치면 다시 확인하지 않아요. 이름·수량 변경이나 재료 추가·삭제는 다시 확인해요.
- 재료 넣기: **자주 쓰는 재료** 버튼이나 `우유, 계란, 두부`처럼 쉼표로 여러 개를 넣어요. 직접 넣은 흔한 재료는 일반 보관 기간의 짧은 쪽으로 기한을 채우고 **예상**으로 표시해요(`public/lib.js`의 `STORAGE_DAYS`). 직접 넣은 기한이 항상 우선이에요.
- 오늘 뭐 먹지: 인원수(기본값은 나와 공유 멤버 수, 1~20)와 요청 문장으로 한 끼를 추천해요. 공유 그룹에서 2인분 이상이면 모든 멤버의 알레르기·싫어하는 음식을 합쳐 적용해요. 추천 화면의 **식단에 넣기**에서 오늘부터 7일 중 날짜와 끼니를 고르면 그 자리만 바꾸고(메뉴가 있으면 바꾸기 확인), 앞으로의 식단이 없으면 그 한 끼로 식단을 시작해요(`POST /api/plan/place`, AI 호출 없음).
- 식단: 월간·주간·일간 달력이에요. 날짜를 누르면 그날의 메뉴, 하루 예정 칼로리(1인 기준), 메뉴별 탄수화물·단백질·지방(g, 열량 비율 %)을 보여줘요. 값이 없는 예전 식단에는 영양 정보를 만들어 보여주지 않아요. 주간 보기에서 메뉴를 다른 날짜로 끌거나 **날짜 옮기기**로 같은 끼니를 옮겨요(`POST /api/plan/move`, 오늘 이후, 빈 자리만). 새 식단을 만들 때 오늘 이후 끼니가 있으면 AI 호출 전에 물어요.
- 메뉴: **레시피 인원**에 맞춰 1인분 재료 양을 바꿔 보여주고, 집에 있는 재료는 `사용 / 보유`로 보여줘요. 부족한 재료는 냉장고에 담기, 상품 찾기, 쿠팡 검색 링크가 있어요. **요리했어요**는 레시피 기준 남은 양을 미리 채운 표에서 고치거나 **다 썼어요**를 체크해 냉장고에 반영해요. 빈칸은 기존 수량을 그대로 둬요. **다른 메뉴**는 그 끼니만 다시 받아요(`POST /api/plan/swap`, AI 1회).
- 장보기: 오늘 이후 끼니에서 냉장고에 없는 재료예요. 검색 조건(가격 낮은순·프리미엄·유기농) 하나를 고르고 **상품 찾기**를 누르면 구매하지 않은 재료 중 아직 조회하지 않은 것만 차례로 조회해요. 구매 완료 체크는 목록 아래로 옮겨요. 복사·공유는 구매하지 않은 항목만 내보내요.
- 채팅: 공유 그룹 멤버끼리 메시지(300자)와 메뉴를 공유하고 좋아요를 눌러요. 화면을 보는 동안 5초마다 새 메시지를 확인해요. **함께 먹을 메뉴로 정하기**는 초대한 사람의 식단의 고른 날짜·끼니에 넣으며, 모든 멤버의 알레르기·싫어하는 음식에 걸리면 넣지 않아요.
- 마이: 로그인 정보, 오늘 남은 AI 횟수, 내 식사 조건(알레르기·싫어하는 음식, 저장을 눌러야 바뀜), 공유 멤버의 식사 조건, 공유 설정이에요. 초대한 사람은 냉장고·식단 공유를 켜고 끄고, 초대 링크(48시간, 한 번만, 만들 때만 보임)를 만들거나 취소하고, 멤버의 공유를 해제해요. 멤버는 그룹에서 나갈 수 있어요.
- 공유 그룹: 한 계정은 한 그룹에만 속해요(초대한 사람 포함 최대 6명). 멤버는 초대한 사람이 켠 냉장고·식단을 읽기만 해요. 서버가 모든 공유 API에서 세션, 승인, 그룹 소속, 공유 범위를 확인해요. 초대 토큰은 해시만 저장해요.
- 로그인 전과 승인 대기 화면의 예시 식단은 고정된 값이며 AI를 호출하지 않아요.

## Supabase 데이터베이스

1. 새 DB에는 [마이그레이션](supabase/migrations/20261204000000_fridge_social.sql)을 적용하세요. 전용 프로젝트 **`xpvgdltrbvyzjfyxnyjn`** 에는 동일한 SQL이 `20261205045919` 버전의 `fridge_social`로 적용되어 있어요. Supabase는 데이터와 사용량을 저장하고, Express의 Auth.js가 세 제공자의 콜백을 처리해요. [Supabase 연결 가이드](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Auth.js OAuth 가이드](https://authjs.dev/getting-started/authentication/oauth)
2. `fridge_private` 스키마는 서버 전용이에요. Data API의 노출 스키마 목록에서 `fridge_private`를 제외하세요. 전용 프로젝트에는 `fridge_app` 역할과 아래 권한이 이미 있어요. 새 DB에서는 기본 마이그레이션 적용 후 아래 SQL을 실행하세요. 접속 비밀번호가 필요한 경우 `psql`의 `\password fridge_app` 또는 비밀번호가 기록되지 않는 운영 절차로 설정하세요.

   ```sql
   create role fridge_app login;
   grant usage on schema fridge_private to fridge_app;
   grant select, insert, update, delete on fridge_private.members, fridge_private.sessions to fridge_app;
   grant select, insert, update on fridge_private.global_usage to fridge_app;
   grant select, insert, update, delete on fridge_private.member_usage to fridge_app;
   grant execute on function fridge_private.reserve_attempt(uuid, integer, integer) to fridge_app;
   ```

3. 앱을 배포하기 전에 [AI 이용 설정 마이그레이션](supabase/migrations/20261205050000_fridge_ai_controls.sql)을 적용하세요. 전용 프로젝트에서는 현재 적용된 `20261205045919` 다음에 이 파일만 적용하세요. 새 DB에서는 기본 마이그레이션 → 역할 및 권한 설정 → AI 마이그레이션 순서로 적용하세요. 기존 회원은 AI 이용 허용과 기본 한도로 시작하며 저장 데이터와 사용량은 유지돼요. 새 예약 함수는 호출 역할의 권한으로 실행돼요. 마이그레이션은 기존 `fridge_app`에 실행 권한을 부여해요. 역할을 나중에 만들었다면 역할 및 권한 설정 후 `grant execute on function fridge_private.reserve_ai_attempt(uuid, uuid, integer, integer, boolean, boolean) to fridge_app;`도 실행하세요.
4. 프로젝트의 **Connect → Transaction pooler**에 표시되는 호스트를 사용하세요. URL 형식은 `postgresql://fridge_app.xpvgdltrbvyzjfyxnyjn:<URL_인코딩된_DB_비밀번호>@<Connect_화면의_호스트>:6543/postgres`예요. 연결 문자열에서 `sslmode` 등 SSL 쿼리 옵션을 빼세요. 앱은 원격 연결에서 TLS 인증서와 호스트를 검증해요. 해당 엔드포인트에 별도 CA가 필요하면 `FRIDGE_DATABASE_CA`에 전체 PEM을 설정하세요. [Supabase SSL 안내](https://supabase.com/docs/guides/platform/ssl-enforcement) · [node-postgres SSL 설정](https://node-postgres.com/features/ssl)
5. 공유 기능을 배포하기 전에 [공유 마이그레이션](supabase/migrations/20261205120000_fridge_share.sql)을 적용하세요. 공유 그룹, 멤버, 초대(해시), 채팅, 좋아요 테이블만 추가하고 기존 테이블은 바꾸지 않아요. 전용 프로젝트에는 `20261205152340` 버전의 `fridge_share`로 적용되어 있어요. `fridge_app` 역할이 있으면 권한도 함께 부여해요. 역할을 나중에 만들었다면 이 파일의 권한 부분을 다시 실행하세요.
6. 오래된 가명 사용량은 AI 사용량을 새로 기록할 때 정리해요. 이용이 없는 날에도 정리하려면 Supabase Cron에서 매일 한국 시간 자정 이후 아래 SQL을 실행하도록 등록하세요. [Supabase Cron 안내](https://supabase.com/docs/guides/cron)

   ```sql
   delete from fridge_private.member_usage
    where day < (statement_timestamp() at time zone 'Asia/Seoul')::date;
   delete from fridge_private.sessions where expires_at <= now();
   ```

## 소셜 로그인 설정

`APP_ORIGIN`에는 사용자가 접속할 고정 주소를 입력하세요. 운영 주소는 GitHub에 등록되고 집밥노트가 응답하는 `https://fridge-app-orpin.vercel.app`이에요. 로컬 콜백을 등록했다면 브라우저도 `http://localhost:3000`으로 접속하세요. `APP_ORIGIN` 끝의 슬래시는 빼세요. [GitHub 저장소](https://github.com/dorapia/fridge-app)

| 제공자 | 운영 콜백 | 로컬 콜백 | 사용 권한 |
| --- | --- | --- | --- |
| Google | `https://fridge-app-orpin.vercel.app/auth/callback/google` | `http://localhost:3000/auth/callback/google` | `openid email profile` |
| 카카오 | `https://fridge-app-orpin.vercel.app/auth/callback/kakao` | `http://localhost:3000/auth/callback/kakao` | `profile_nickname` |
| 네이버 | `https://fridge-app-orpin.vercel.app/auth/callback/naver` | `http://localhost:3000/auth/callback/naver` | 콘솔에서 **별명** 설정. OAuth의 `scope` 값은 비워요. |

- **Google**의 Google Auth Platform에서 Branding과 Audience를 설정하세요. 일반 회원을 받으려면 External을 선택하고, Clients에서 **웹 애플리케이션** OAuth 클라이언트를 만들어 승인된 리디렉션 URI에 콜백을 입력하세요. 외부 앱의 Testing은 일반적으로 등록된 테스터 100명까지예요. 이 앱이 사용하는 기본 로그인 범위에는 테스트 사용자 등록과 7일 만료 예외가 적용돼요. Workspace 정책과 브랜드 인증 요건은 프로젝트에서 확인하세요. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Google 사용자 유형과 테스트 제한](https://support.google.com/cloud/answer/15549945)
- **카카오**에서 카카오 로그인을 활성화하세요. **앱 → 플랫폼 키 → REST API 키**에서 콜백을 등록하고 해당 키와 Client Secret을 사용하세요. **카카오 로그인 → 동의항목**에서 닉네임을 설정하세요. 이 앱은 OAuth와 사용자 정보 조회 API를 사용해요. 사용자 탈퇴와 관리자 삭제에서 연결 해제를 호출하므로 서버 환경에 서비스 앱 어드민 키도 필요해요. 테스트 앱은 초대된 팀원 계정으로만 로그인할 수 있어요. 개인정보 동의항목 추가 권한이나 정식 앱의 검수 조건은 콘솔에서 확인하세요. [카카오 로그인 설정](https://developers.kakao.com/docs/ko/kakaologin/prerequisite) · [카카오 연결 해제](https://developers.kakao.com/docs/ko/kakaologin/rest-api#unlink) · [카카오 테스트 앱 오류](https://developers.kakao.com/docs/en/kakaologin/trouble-shooting)
- **네이버**에서 애플리케이션에 네이버 로그인 API를 추가하고 PC 웹 환경의 서비스 URL과 콜백 URL을 등록하세요. 제공 정보는 별명만 사용해요. 개발 중에는 앱 등록자와 등록된 관리자·테스터만 로그인할 수 있고, 테스터는 최대 20명이에요. 공개 전 공식 로그인 버튼과 운영자 연락처가 있는 개인정보 안내를 준비하고, 로그인부터 승인과 탈퇴까지의 테스트 방법을 포함해 사전 검수를 신청하세요. [네이버 앱 관리](https://developers.naver.com/docs/common/openapiguide/appconf.md) · [네이버 개발 가이드](https://developers.naver.com/docs/login/devguide/devguide.md) · [네이버 사전 검수](https://developers.naver.com/docs/login/verify/verify.md) · [네이버 버튼 가이드](https://developers.naver.com/docs/login/bi/bi.md)

## 환경 변수와 Vercel

장보기 상품 조회에는 [에이픽 쿠팡 상품 조회 API](https://apick.app/dev_guide/coupang_product)를 사용해요. 에이픽에서 발급받은 키를 서버 환경 변수 `APICK_API_KEY`에 저장하세요. Vercel에서는 Production에 추가한 뒤 재배포하고, 로컬에서는 `npm start`가 읽는 `.env`에 추가하세요. `npm run mock`에서 실제 상품 조회를 점검하려면 키를 실행 환경에 주입하세요.

장보기의 **상품 찾기**나 메뉴 화면의 부족한 재료에서 **상품 찾기**를 누르면 에이픽이 반환한 쿠팡 상품명, 표시 가격, 재고 상태를 보여줘요. 조회 건당 포인트가 차감될 수 있어요. 가격 낮은순은 반환된 후보 내에서 적용하고, 유기농·프리미엄은 검색어로 적용해요. 배송지와 옵션에 따른 재고 및 결제금액은 판매처에서 확인할 수 있어요.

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
| `MOCK_AI` | 선택. `1`이면 로그인, 승인, AI 이용 중지 설정을 적용하고 예시 응답을 제공해요. 모의 호출은 한도를 적용하거나 사용량에 기록하지 않아요. |
| `AI_USER_DAILY_LIMIT` / `AI_GLOBAL_DAILY_LIMIT` | 선택. 1~1,000,000의 정수. 일반 이용의 기본 개인 5회와 공유 한도 50회예요. |

두 무작위 값은 `openssl rand -hex 32`를 각각 실행해서 만들어 주세요. 기존 Vercel의 `APP_PASSWORD` 및 `/api/login` 전용 방화벽 규칙은 새 로그인에 사용되지 않아요. OAuth 또는 DB 설정이 없으면 운영 기능은 잠겨요. [Vercel 환경 변수](https://vercel.com/docs/environment-variables)

DB 접속과 제공자 등록을 마친 뒤 운영 환경 변수를 입력하고 새 배포에 반영하세요. 첫 점검은 `MOCK_AI=1`로 진행할 수 있어요. 운영 고정 주소에서 Google 관리자 로그인 → 회원 관리에서 본인 승인 → 카카오·네이버 로그인 및 승인·거절 확인 → 승인된 회원의 저장·탈퇴 확인 순으로 진행하세요. 모의 AI 호출은 사용량을 차감하지 않아요. 공개 검수에 필요한 자료를 제출하고, 실제 AI를 켤 때 `MOCK_AI`를 제거하고 `ANTHROPIC_API_KEY`를 설정하세요.

Vercel의 함수 실행 한도는 `vercel.json`에서 300초로 설정해요. 서버는 먼저 285초에 AI 호출을 중단하며, 기다리는 동안 10초마다 응답 연결을 유지해요. 사진은 함수 요청 본문 한도를 고려해 장당 base64 800,000자 이하로 최대 5장까지 전송해요.

## 승인과 데이터

- 첫 로그인은 모두 승인 대기예요. 관리자는 설정된 주소를 Google이 검증한 로그인 세션으로 접속하고 **회원 관리**에서 본인과 다른 회원을 승인할 수 있어요. 회원은 제공자와 제공자가 발급한 고유 ID를 기준으로 식별하고, 이메일이 같아도 계정을 연결하지 않아요.
- `/admin`에서 회원별 AI 이용을 허용하거나 중지하고, 하루 최대 이용 횟수를 1~1,000,000으로 설정할 수 있어요. 한도 입력란을 비우면 `AI_USER_DAILY_LIMIT`을 따릅니다. AI 이용 중지는 승인·차단과 별도이며 승인된 회원은 저장된 재료와 식단을 계속 볼 수 있어요. 설정 저장 후 다음 AI 시도부터 적용돼요. 목록에는 승인 상태, AI 이용 중지 여부, 적용 한도, 오늘 이용 횟수가 표시돼요.
- 승인된 회원이 `ADMIN_EMAIL`로 확인된 Google 관리자 세션에서 이용하면 개인 한도와 일반 회원의 공유 한도를 적용받지 않아요. 관리자 호출도 오늘 및 누적 사용량에 별도로 집계되며 일반 회원의 공유 한도에 영향을 주지 않아요. 관리자 세션에도 승인과 AI 이용 허용 설정이 필요해요.
- 차단한 회원은 기존 세션으로도 앱을 사용할 수 없어요. 차단 상태를 유지하려면 회원 기록을 유지하세요. 삭제 후 재가입은 승인 대기와 기본 AI 설정부터 시작해요.
- 사진 인식과 식단 생성의 Anthropic API 요청은 각각 한 회로 집계해요. 서버는 알레르기 검사 재요청을 포함해 각 호출 전에 세션, 승인, AI 이용 설정 및 적용 한도를 DB 트랜잭션에서 다시 확인해요. 이미 시작한 뒤 오류·취소된 요청도 사용량에 포함돼요. SDK 자동 재시도와 Anthropic 서버측 모델 대체는 꺼져 있어요. 같은 제공자의 같은 계정으로 탈퇴 당일에 재가입하면 그날의 사용량은 이어져요. 하루 경계는 한국 시간 자정이에요.
- 재료, 식단 조건, 식단, 장보기 체크 상태와 검색 조건은 로그인한 계정에 저장해요. 공유 그룹, 초대, 채팅 메시지, 좋아요는 별도 테이블에 저장하며 회원 탈퇴나 관리자 삭제 때 함께 지워요(그룹을 나가도 보낸 메시지는 그 그룹에 남아요). 사진은 Anthropic으로 전송하며 집밥노트에 저장하지 않아요. HEIC가 안 열리면 JPG나 PNG를 사용하세요. [Anthropic 개인정보 안내](https://privacy.anthropic.com/)
- 알레르기를 쉼표로 구분해 주세요. 띄어쓰기·점·조사·짧은 문장으로 적어도 서버 검사는 넓게 나눠 걸러요(해석 결과는 입력칸 아래에 보여요). 단어 목록에 없는 식품은 같은 글자만 걸러요. 앱에서 제외를 요청하고 한 번 더 검사하지만 식재료와 성분표는 직접 확인해야 해요. 유통기한이 지난 재료는 식단 생성에서 제외하고, 물·소금·후추·설탕·식용유는 집에 있다고 가정해요.
- 카카오와 네이버의 회원 탈퇴 또는 관리자 삭제에는 제공자 연결 해제가 포함돼요. 제공자가 일시적으로 실패하면 삭제 요청을 다시 시도할 수 있어요. 서비스 밖에서 사용자가 직접 연결을 해제할 때의 공급자 웹훅은 이 버전에 없어요. 공개 검수 전 `/privacy`의 운영자 연락처와 실제 보관·처리 정책, 로그인 버튼 표시를 검토하세요.
