import { Auth, customFetch } from "@auth/core";
import { getToken } from "@auth/core/jwt";
import Google from "@auth/core/providers/google";
import Kakao from "@auth/core/providers/kakao";
import Naver from "@auth/core/providers/naver";
import { AppError } from "./errors.js";
import { createAccounts, createPool, MAX_AI_DAILY_LIMIT, SESSION_SECONDS } from "./accounts.js";

const names = { google: "Google", kakao: "카카오", naver: "네이버" };
const loopbacks = ["localhost", "127.0.0.1", "[::1]"];
const email = (value) => typeof value === "string" ? value.trim().toLowerCase() : "";

export function oauthIdentity(account, profile, user) {
  const provider = account?.provider;
  if (!Object.hasOwn(names, provider)) return null;
  const subject = { google: profile?.sub, kakao: profile?.id, naver: profile?.response?.id }[provider];
  if ((typeof subject !== "string" && !(provider === "kakao" && Number.isSafeInteger(subject))) ||
      !String(subject).trim() || String(subject) !== account.providerAccountId) return null;
  if (provider === "naver" && (typeof account.refresh_token !== "string" || !account.refresh_token)) return null;
  return {
    provider,
    subject: String(subject),
    name: (typeof user?.name === "string" && user.name.trim().slice(0, 100)) || `${names[provider]} 회원`,
    revocation: provider === "kakao" ? String(subject) : provider === "naver" ? account.refresh_token : null,
    verifiedGoogleEmail: provider === "google" && profile.email_verified === true ? email(profile.email) : "",
  };
}

export function isAdmin(member, token, adminEmail) {
  return Boolean(member && member.provider === "google" && token.provider === "google" &&
    member.status !== "blocked" && member.status !== "rejected" && adminEmail &&
    token.verifiedGoogleEmail === adminEmail);
}

function providerConfigs(credentials, callbackState, fetchProvider) {
  const fetchOptions = fetchProvider ? { [customFetch]: fetchProvider } : {};
  return [
    Google({ ...credentials.google, ...fetchOptions, checks: ["pkce", "state", "nonce"], authorization: { params: { scope: "openid email profile" } } }),
    Kakao({
      ...credentials.kakao, ...fetchOptions,
      checks: ["state"],
      authorization: { url: "https://kauth.kakao.com/oauth/authorize", params: { scope: "profile_nickname" } },
    }),
    Naver({
      ...credentials.naver,
      checks: ["state"],
      authorization: { url: "https://nid.naver.com/oauth2.0/authorize", params: { scope: "" } },
      client: { token_endpoint_auth_method: "client_secret_post" },
      // Naver requires the callback state in the token POST. Auth.js validates it
      // before invoking this fetch. Naver consent fields are configured in its console.
      [customFetch]: (url, options) => {
        if (String(url) === "https://nid.naver.com/oauth2.0/token") {
          options.body.set("state", callbackState);
        }
        return (fetchProvider ?? fetch)(url, options);
      },
    }),
  ];
}

export function createSocialAuth({ origin, secret, credentials, accounts, adminEmail, fetchProvider }) {
  const secure = origin.startsWith("https:");
  const cookieName = secure ? "__Host-fridge-session" : "fridge-session";
  const cookieOptions = { httpOnly: true, secure, sameSite: "lax", path: "/" };
  const providerPattern = "(google|kakao|naver)";
  const signin = new RegExp(`^/auth/signin/${providerPattern}$`);
  const callback = new RegExp(`^/auth/callback/${providerPattern}$`);

  return {
    origin,
    clear(res) {
      res.clearCookie(cookieName, cookieOptions);
    },

    async read(req) {
      // Read only the host-only session cookie. Bearer credentials aren't supported.
      const token = await getToken({
        req: { headers: new Headers({ cookie: req.headers.cookie ?? "" }) },
        secret, cookieName, salt: cookieName,
      });
      if (!token?.sid) return null;
      const member = await accounts.member(token.sid);
      if (!member || member.provider !== token.provider) return null;
      return { ...member, sessionId: token.sid, admin: isAdmin(member, token, adminEmail) };
    },

    async handle(req, res) {
      const url = new URL(origin + req.originalUrl);
      const starting = req.method === "POST" && signin.test(url.pathname);
      if (!(starting || (req.method === "GET" && (url.pathname === "/auth/csrf" || callback.test(url.pathname))))) {
        return res.sendStatus(404);
      }
      if (starting && req.headers.origin !== origin) return res.sendStatus(403);
      const body = starting ? new URLSearchParams({
        csrfToken: typeof req.body?.csrfToken === "string" ? req.body.csrfToken : "",
        callbackUrl: origin + "/",
      }) : undefined;
      const request = new Request(url, {
        method: req.method,
        headers: { cookie: req.headers.cookie ?? "", ...(starting && { "content-type": "application/x-www-form-urlencoded", "x-auth-return-redirect": "1" }) },
        body,
      });
      const response = await Auth(request, {
        basePath: "/auth",
        secret,
        trustHost: true,
        useSecureCookies: secure,
        pages: { signIn: "/", error: "/" },
        providers: providerConfigs(credentials, url.searchParams.get("state"), fetchProvider),
        cookies: { sessionToken: { name: cookieName, options: cookieOptions } },
        session: { strategy: "jwt", maxAge: SESSION_SECONDS },
        // OAuth responses and error detail can contain credentials and profile data.
        logger: { error: (error) => console.error("[oauth]", error.type ?? error.name), warn: () => {}, debug: () => {} },
        callbacks: {
          signIn: ({ account, profile, user }) => Boolean(oauthIdentity(account, profile, user)),
          async jwt({ token, account, profile, user }) {
            if (!account) return token;
            const identity = oauthIdentity(account, profile, user);
            if (!identity) return null;
            const sid = await accounts.register(identity);
            return { sid, provider: identity.provider, verifiedGoogleEmail: identity.verifiedGoogleEmail };
          },
        },
      });
      for (const [key, value] of response.headers) {
        if (key !== "set-cookie") res.set(key, value);
      }
      for (const cookie of response.headers.getSetCookie()) res.append("Set-Cookie", cookie);
      res.set("Cache-Control", "no-store");
      res.status(response.status).send(await response.text());
    },
  };
}

export function providerUnlink(credentials, fetchProvider = fetch) {
  return async function unlink(provider, value) {
    const kakao = provider === "kakao";
    const url = kakao ? "https://kapi.kakao.com/v1/user/unlink" : "https://nid.naver.com/oauth2.0/revoke";
    const body = new URLSearchParams(kakao
      ? { target_id_type: "user_id", target_id: value }
      : {
          client_id: credentials.naver.clientId, client_secret: credentials.naver.clientSecret,
          token: value, token_type_hint: "refresh_token",
        });
    try {
      const response = await fetchProvider(url, {
        method: "POST",
        headers: kakao ? { Authorization: "KakaoAK " + credentials.kakao.adminKey } : undefined,
        body,
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      if (response.ok || (kakao && response.status === 400 && (await response.json()).code === -101)) return;
    } catch {
      // Keep the membership available for a retry when the provider is unavailable.
    }
    throw new AppError(502, "소셜 로그인 연결 해제에 실패했어요. 잠시 후 다시 시도해 주세요.");
  };
}

function limit(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  return /^\d+$/.test(raw) && Number(raw) > 0 && Number(raw) <= MAX_AI_DAILY_LIMIT ? Number(raw) : null;
}

export function configureSocial(env, { secure = false } = {}) {
  const text = (key) => env[key]?.trim();
  const credentials = Object.fromEntries(Object.keys(names).map((provider) => [
    provider, { clientId: text(`AUTH_${provider.toUpperCase()}_ID`), clientSecret: text(`AUTH_${provider.toUpperCase()}_SECRET`) },
  ]));
  const kakaoAdminKey = text("AUTH_KAKAO_ADMIN_KEY");
  const secret = text("AUTH_SECRET");
  const identitySecret = text("IDENTITY_HASH_SECRET");
  const adminEmail = email(text("ADMIN_EMAIL"));
  const connection = text("FRIDGE_DATABASE_URL");
  const ca = text("FRIDGE_DATABASE_CA");
  const userLimit = limit(text("AI_USER_DAILY_LIMIT"), 5);
  const globalLimit = limit(text("AI_GLOBAL_DAILY_LIMIT"), 50);
  let origin;
  try {
    const url = new URL(text("APP_ORIGIN"));
    const local = loopbacks.includes(url.hostname);
    if (url.origin === text("APP_ORIGIN") && (url.protocol === "https:" || (!secure && local && url.protocol === "http:"))) {
      origin = url.origin;
    }
  } catch {
    // Missing or malformed origin locks the app.
  }
  if (!origin || !kakaoAdminKey || !secret || secret.length < 32 || !identitySecret || identitySecret.length < 32 ||
      identitySecret === secret || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail) ||
      !/^postgres(?:ql)?:\/\//.test(connection ?? "") || !userLimit || !globalLimit ||
      Object.values(credentials).some(({ clientId, clientSecret }) => !clientId || !clientSecret)) return null;

  let ssl;
  try {
    const db = new URL(connection);
    // SSL parameters in the DSN override the pg SSL options.
    if ([...db.searchParams.keys()].some((key) => /^(ssl|uselibpqcompat)/i.test(key)) || !db.hostname) return null;
    ssl = !secure && loopbacks.includes(db.hostname) ? false : { rejectUnauthorized: true, ...(ca && { ca }) };
  } catch {
    return null;
  }
  const unlink = providerUnlink({ ...credentials, kakao: { ...credentials.kakao, adminKey: kakaoAdminKey } });
  const accounts = createAccounts(createPool(connection, ssl), identitySecret, { userLimit, globalLimit, unlink });
  return { accounts, auth: createSocialAuth({ origin, secret, credentials, accounts, adminEmail }) };
}
