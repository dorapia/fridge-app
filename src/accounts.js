import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import pg from "pg";
import { replacePlan } from "../public/lib.js";
import { AppError } from "./errors.js";
import { createShare } from "./share.js";

export const SESSION_SECONDS = 60 * 60 * 24 * 7;
export const MAX_AI_DAILY_LIMIT = 1_000_000;
const today = "(statement_timestamp() at time zone 'Asia/Seoul')::date";

export function createPool(connectionString, ssl) {
  const pool = new pg.Pool({ connectionString, ssl, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 5000 });
  pool.on("error", () => console.error("[database] idle connection error"));
  return {
    query: (sql, args) => pool.query(sql, args),
    async transaction(work) {
      const connection = await pool.connect();
      try {
        await connection.query("begin");
        const result = await work(connection);
        await connection.query("commit");
        return result;
      } catch (error) {
        await connection.query("rollback");
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}

export function createAccounts(db, identitySecret, { userLimit, globalLimit, unlink }) {
  const revocationKey = createHmac("sha256", identitySecret).update("fridge/revocation/v1").digest();

  function encryptRevocation(value, identityKey) {
    if (!value) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", revocationKey, iv);
    cipher.setAAD(Buffer.from(identityKey));
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }

  function decryptRevocation(value, identityKey) {
    const data = Buffer.from(value, "base64");
    const decipher = createDecipheriv("aes-256-gcm", revocationKey, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(identityKey));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  }
  const query = (sql, args) => db.query(sql, args);
  async function one(sql, args) {
    return (await query(sql, args)).rows[0] ?? null;
  }

  return {
    share: createShare(db),

    async register({ provider, subject, name, revocation }) {
      const key = createHmac("sha256", identitySecret).update(provider + ":" + subject).digest("hex");
      await query("delete from fridge_private.sessions where expires_at <= now()");
      // A single statement keeps account creation and session issuance consistent with deletion.
      const row = await one(`
        with member as (
          insert into fridge_private.members (identity_key, provider, display_name, revocation)
            values ($1, $2, $3, $5)
            on conflict (identity_key) do update set display_name = excluded.display_name,
              revocation = coalesce(excluded.revocation, members.revocation)
            returning id
        )
        insert into fridge_private.sessions (member_id, expires_at)
          select id, now() + make_interval(secs => $4) from member returning id
      `, [key, provider, name, SESSION_SECONDS, encryptRevocation(revocation, key)]);
      return row.id;
    },

    member(sessionId) {
      return one(`
        select m.id, m.provider, m.status, m.display_name as name
        from fridge_private.sessions s join fridge_private.members m on m.id = s.member_id
        where s.id = $1 and s.expires_at > now()
      `, [sessionId]);
    },

    async logout(sessionId) {
      await query("delete from fridge_private.sessions where id = $1", [sessionId]);
    },

    async remove(memberId) {
      await db.transaction(async (transaction) => {
        const { rows: [member] } = await transaction.query(`
          select provider, revocation, identity_key from fridge_private.members where id = $1 for update
        `, [memberId]);
        if (!member) return;
        if (member.revocation) await unlink(member.provider, decryptRevocation(member.revocation, member.identity_key));
        await transaction.query("delete from fridge_private.members where id = $1", [memberId]);
      });
    },

    async draft(memberId) {
      const row = await one("select draft, plan from fridge_private.members where id = $1 and status = 'approved'", [memberId]);
      if (!row) throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
      return { ...row.draft, plan: row.plan };
    },

    async saveDraft(memberId, draft) {
      const result = await query("update fridge_private.members set draft = $2 where id = $1 and status = 'approved'", [memberId, draft]);
      if (!result.rowCount) throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    },

    /** 새 식단으로 바꾸면서 이전 식단은 plan.history 에 남겨요. */
    async savePlan(memberId, plan) {
      await this.changePlan(memberId, ({ plan: old }) => replacePlan(old, plan));
    },

    /** "오늘 한 끼" 추천은 식단(days)을 건드리지 않고 plan 안에 하나만 둬요. */
    async saveSuggestion(memberId, suggestion) {
      const result = await query(`
        update fridge_private.members
          set plan = coalesce(plan, '{"days":[]}'::jsonb) || jsonb_build_object('suggestion', $2::jsonb)
          where id = $1 and status = 'approved'
      `, [memberId, JSON.stringify(suggestion)]);
      if (!result.rowCount) throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    },

    /** 저장된 식단과 추천을 잠그고 change 가 돌려준 식단으로 바꿔요. */
    async changePlan(memberId, change) {
      return db.transaction(async (transaction) => {
        const { rows: [row] } = await transaction.query(
          "select draft, plan from fridge_private.members where id = $1 and status = 'approved' for update", [memberId]);
        if (!row) throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
        const plan = change(row);
        await transaction.query("update fridge_private.members set plan = $2 where id = $1", [memberId, JSON.stringify(plan)]);
        return plan;
      });
    },

    async reserve({ id, sessionId, admin }, mock) {
      const { result } = await one("select fridge_private.reserve_ai_attempt($1, $2, $3, $4, $5, $6) as result",
        [id, sessionId, userLimit, globalLimit, admin === true, mock === true]);
      if (result === "member") throw new AppError(429, "오늘 내 AI 이용 한도에 도달했어요. 한국 시간 자정에 초기화돼요.");
      if (result === "global") throw new AppError(429, "오늘 집밥노트 전체 AI 이용 한도에 도달했어요. 한국 시간 자정에 초기화돼요.");
      if (result === "suspended") throw new AppError(403, "이 계정의 AI 이용이 중지되어 있어요.");
      if (result !== "ok") throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    },

    /** 화면 표시용 남은 횟수. 실제 차감과 거절은 reserve 가 해요. */
    async usage({ id, admin, provider }) {
      const row = await one(`
        select m.ai_enabled as enabled, coalesce(m.ai_daily_limit, $2)::int as limit,
               coalesce(u.attempts, 0)::int as used,
               coalesce((select attempts from fridge_private.global_usage where day = ${today}), 0)::int as "globalUsed"
        from fridge_private.members m
        left join fridge_private.member_usage u on u.identity_key = m.identity_key and u.day = ${today}
        where m.id = $1
      `, [id, userLimit]);
      if (!row) return null;
      const { enabled } = row;
      // reserve_ai_attempt 와 같은 조건: 검증된 Google 관리자 세션은 한도가 없어요.
      if (admin === true && provider === "google") {
        return { enabled, unlimited: true, limit: null, remaining: enabled ? null : 0, shared: false };
      }
      const own = Math.max(0, row.limit - row.used);
      const global = Math.max(0, globalLimit - row.globalUsed);
      return { enabled, unlimited: false, limit: row.limit, remaining: enabled ? Math.min(own, global) : 0, shared: enabled && global < own };
    },

    async adminList(adminId) {
      const { members, totals } = await one(`
        with members as (
          select m.id, m.provider, m.display_name, m.status, m.created_at, m.ai_enabled, m.ai_daily_limit,
                 coalesce(u.attempts, 0) as attempts, coalesce(u.admin_attempts, 0) as admin_attempts,
                 case when m.id = $1 then null else coalesce(m.ai_daily_limit, $2) end as effective_daily_limit
          from fridge_private.members m
          left join fridge_private.member_usage u on u.identity_key = m.identity_key and u.day = ${today}
        ), totals as (
          select coalesce(sum(attempts) filter (where day = ${today}), 0)::int as today,
                 coalesce(sum(attempts), 0) as lifetime,
                 coalesce(sum(admin_attempts) filter (where day = ${today}), 0) as "adminToday",
                 coalesce(sum(admin_attempts), 0) as "adminLifetime"
          from fridge_private.global_usage
        )
        select (select coalesce(json_agg(members order by created_at desc), '[]') from members) as members,
               (select row_to_json(totals) from totals) as totals
      `, [adminId, userLimit]);
      return { members, totals, userLimit, globalLimit, maxUserLimit: MAX_AI_DAILY_LIMIT };
    },

    async changeAiSettings(id, { enabled, dailyLimit }) {
      const changed = await query(`
        update fridge_private.members set ai_enabled = $2, ai_daily_limit = $3 where id = $1
      `, [id, enabled, dailyLimit]);
      if (!changed.rowCount) throw new AppError(409, "회원 상태가 바뀌었어요. 목록을 다시 확인해 주세요.");
    },

    async changeStatus(id, action) {
      // Approval of a blocked/rejected account is also the explicit reinstatement action.
      const states = {
        approve: ["approved", ["pending", "rejected", "blocked"]],
        reject: ["rejected", ["pending"]],
        block: ["blocked", ["approved", "pending"]],
      };
      const [status, allowed] = states[action];
      const changed = await query(`
        update fridge_private.members set status = $2 where id = $1 and status = any($3::text[])
      `, [id, status, allowed]);
      if (!changed.rowCount) throw new AppError(409, "회원 상태가 바뀌었어요. 목록을 다시 확인해 주세요.");
    },
  };
}
