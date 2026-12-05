import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import pg from "pg";
import { AppError } from "./errors.js";

export const SESSION_SECONDS = 60 * 60 * 24 * 7;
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
        select m.id, m.provider, m.status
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

    async savePlan(memberId, plan) {
      const result = await query("update fridge_private.members set plan = $2 where id = $1 and status = 'approved'", [memberId, plan]);
      if (!result.rowCount) throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    },

    async reserve(memberId) {
      const { result } = await one("select fridge_private.reserve_attempt($1, $2, $3) as result", [memberId, userLimit, globalLimit]);
      if (result === "member") throw new AppError(429, "오늘 내 AI 이용 한도에 도달했어요. 한국 시간 자정에 초기화돼요.");
      if (result === "global") throw new AppError(429, "오늘 냉털 전체 AI 이용 한도에 도달했어요. 한국 시간 자정에 초기화돼요.");
      if (result !== "ok") throw new AppError(403, "승인된 계정만 이용할 수 있어요.");
    },

    async adminList() {
      const members = await query(`
        select m.id, m.provider, m.display_name, m.status, m.created_at, coalesce(u.attempts, 0) as attempts
        from fridge_private.members m
        left join fridge_private.member_usage u on u.identity_key = m.identity_key and u.day = ${today}
        order by m.created_at desc
      `);
      const totals = await one(`
        select coalesce(sum(attempts) filter (where day = ${today}), 0)::int as today,
               coalesce(sum(attempts), 0) as lifetime
        from fridge_private.global_usage
      `);
      return { members: members.rows, totals, userLimit, globalLimit };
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
