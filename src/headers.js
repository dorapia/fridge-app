// Vercel 에서는 정적 파일이 Express 를 거치지 않아요.
// 값을 바꾸면 vercel.json 의 headers 도 같이 바꿔 주세요. (테스트가 확인해요)
export const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
