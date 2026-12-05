import Anthropic from "@anthropic-ai/sdk";

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

const OVERLOADED = "AI 서버가 지금 붐벼요. 잠시 후 다시 시도해 주세요.";

/** 어떤 오류든 사용자에게 보여줄 한국어 AppError 로 바꿔요. */
export function toAppError(error) {
  if (error instanceof AppError) return error;

  // express.json() 오류
  if (error?.type === "entity.too.large") return new AppError(413, "보내는 데이터가 너무 커요(한 번에 약 4MB까지). 사진 수를 줄여 주세요.");
  if (error?.type === "entity.parse.failed") return new AppError(400, "요청 형식이 올바르지 않아요.");

  // Anthropic SDK 오류: 구체적인 것부터 확인해요.
  if (error instanceof Anthropic.AuthenticationError) {
    return new AppError(502, "API 키가 올바르지 않아요. 서버의 ANTHROPIC_API_KEY 를 확인해 주세요.");
  }
  if (error instanceof Anthropic.PaymentRequiredError) {
    return new AppError(502, "API 결제 상태를 확인해 주세요. (크레딧 부족일 수 있어요)");
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new AppError(502, "이 API 키로는 사용할 권한이 없어요.");
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new AppError(502, "AI 모델을 찾을 수 없어요. 계정에서 모델을 사용할 수 있는지 확인해 주세요.");
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AppError(429, "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.");
  }
  if (error instanceof Anthropic.ContentTooLargeError) {
    return new AppError(413, "사진 용량이 너무 커요. 사진 수를 줄여 주세요.");
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new AppError(502, "AI가 요청을 처리하지 못했어요. 사진이나 입력을 바꿔 보고, 계속되면 서버 로그를 확인해 주세요.");
  }
  if (error instanceof Anthropic.InternalServerError) return new AppError(503, OVERLOADED);
  if (error instanceof Anthropic.APIUserAbortError) return new AppError(499, "요청이 취소됐어요.");
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AppError(504, "AI 응답이 너무 오래 걸려요. 다시 시도해 주세요.");
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new AppError(502, "AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
  }
  if (error instanceof Anthropic.APIError) {
    // 스트리밍 도중의 오류는 HTTP 상태 없이 type 만 와요.
    if (error.type === "overloaded_error" || error.type === "api_error") return new AppError(503, OVERLOADED);
    if (error.type === "rate_limit_error") return new AppError(429, "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.");
    return new AppError(502, "AI 호출 중 오류가 났어요. 잠시 후 다시 시도해 주세요.");
  }
  if (error instanceof Anthropic.AnthropicError) {
    return new AppError(502, "AI 응답을 받는 중 문제가 생겼어요. 다시 시도해 주세요.");
  }
  return new AppError(500, "서버에서 알 수 없는 오류가 났어요.");
}
