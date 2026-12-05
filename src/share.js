import { createHash, randomBytes } from "node:crypto";
import { AppError } from "./errors.js";

// 공유 그룹: 초대한 사람(소유자)의 냉장고·식단을 켜진 범위만 멤버가 읽어요.
export const SHARE_LIMITS = {
  inviteHours: 48,
  invitesPerDay: 10,
  members: 5, // 소유자를 빼고
  messageLength: 300,
  messagesPerMinute: 10,
  messagesPerDay: 300,
  messagesShown: 50,
};

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const hashToken = (token) => createHash("sha256").update(token).digest("hex");

const forbidden = () => new AppError(403, "공유 그룹의 멤버만 이용할 수 있어요.");

export function createShare(db) {
  const query = (sql, args) => db.query(sql, args);
  const one = async (sql, args) => (await query(sql, args)).rows[0] ?? null;

  /** 내 역할. 다른 그룹의 멤버이면 member, 아니고 내 그룹이 있으면 owner. */
  async function membership(memberId, client = db) {
    const { rows: [joined] } = await client.query(
      "select owner_id from fridge_private.share_members where member_id = $1", [memberId]);
    if (joined) return { role: "member", ownerId: joined.owner_id };
    const { rows: [own] } = await client.query("select owner_id from fridge_private.share_groups where owner_id = $1", [memberId]);
    return own ? { role: "owner", ownerId: memberId } : { role: "none", ownerId: null };
  }

  /** 소유자와 멤버(승인된 계정만). 각자의 알레르기·싫어하는 음식도 함께예요. */
  async function people(ownerId, client = db) {
    const { rows } = await client.query(`
      select m.id, m.display_name as name, m.provider, m.id = $1 as owner,
             coalesce(m.draft->'conditions'->>'allergies', '') as allergies,
             coalesce(m.draft->'conditions'->>'dislikes', '') as dislikes
      from fridge_private.members m
      where m.status = 'approved' and (m.id = $1 or m.id in (select member_id from fridge_private.share_members where owner_id = $1))
      order by m.id = $1 desc, (select joined_at from fridge_private.share_members s where s.member_id = m.id)
    `, [ownerId]);
    return rows;
  }

  async function group(ownerId, client = db) {
    const { rows: [row] } = await client.query(`
      select g.share_fridge as fridge, g.share_plan as plan, o.display_name as "ownerName", o.status = 'approved' as active
      from fridge_private.share_groups g join fridge_private.members o on o.id = g.owner_id where g.owner_id = $1
    `, [ownerId]);
    return row ?? null;
  }

  /** 소유자 또는 멤버로 속한 그룹. 소유자가 이용할 수 없는 상태면 공유도 멈춰요. */
  async function activeGroup(memberId) {
    const { role, ownerId } = await membership(memberId);
    if (role === "none") throw forbidden();
    const info = await group(ownerId);
    if (!info?.active) throw new AppError(403, "공유한 사람의 계정을 지금 이용할 수 없어요.");
    return { role, ownerId, ...info };
  }

  async function findInvite(token, client, lock = false) {
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
      throw new AppError(404, "초대 링크가 올바르지 않거나 취소됐어요.");
    }
    const { rows: [invite] } = await client.query(`
      select i.id, i.owner_id, i.expires_at <= now() as expired, i.used_at is not null as used, i.revoked_at is not null as revoked,
             o.display_name as "ownerName", o.status = 'approved' as active, g.share_fridge as fridge, g.share_plan as plan
      from fridge_private.share_invites i
      join fridge_private.share_groups g on g.owner_id = i.owner_id
      join fridge_private.members o on o.id = i.owner_id
      where i.token_hash = $1 ${lock ? "for update of i" : ""}
    `, [hashToken(token)]);
    if (!invite || invite.revoked || !invite.active) throw new AppError(404, "초대 링크가 올바르지 않거나 취소됐어요.");
    if (invite.used) throw new AppError(410, "이미 사용한 초대 링크예요. 새 링크를 받아 주세요.");
    if (invite.expired) throw new AppError(410, "초대 링크가 만료됐어요. 새 링크를 받아 주세요.");
    return invite;
  }

  async function memberCount(ownerId, client = db) {
    const { rows: [row] } = await client.query(
      "select count(*)::int as count from fridge_private.share_members where owner_id = $1", [ownerId]);
    return row.count;
  }

  return {
    membership,

    /** 마이 화면과 기본 인원수에 쓰는 내 공유 상태 */
    async overview(memberId) {
      const { role, ownerId } = await membership(memberId);
      if (role === "none") return { role, members: [], invite: null };
      const info = await group(ownerId);
      const members = (await people(ownerId)).map((person) => ({ ...person, me: person.id === memberId }));
      const invite = role === "owner" ? await one(`
        select expires_at as "expiresAt" from fridge_private.share_invites
        where owner_id = $1 and used_at is null and revoked_at is null and expires_at > now()
        order by created_at desc limit 1
      `, [ownerId]) : null;
      return {
        role, ownerId, ownerName: info.ownerName, active: info.active,
        fridge: info.fridge, plan: info.plan, members, invite,
      };
    },

    async settings(ownerId, { fridge, plan }) {
      if ((await membership(ownerId)).role === "member") throw new AppError(409, "다른 사람의 공유 그룹에 있어요. 나간 뒤 설정할 수 있어요.");
      await query(`
        insert into fridge_private.share_groups (owner_id, share_fridge, share_plan) values ($1, $2, $3)
        on conflict (owner_id) do update set share_fridge = excluded.share_fridge, share_plan = excluded.share_plan
      `, [ownerId, fridge, plan]);
    },

    /** 새 초대 링크. 이전에 만든 쓰지 않은 링크는 취소돼요. 토큰 원문은 저장하지 않아요. */
    async createInvite(ownerId) {
      return db.transaction(async (client) => {
        // 같은 계정의 초대·수락을 차례로 처리해요.
        await client.query("select id from fridge_private.members where id = $1 for update", [ownerId]);
        if ((await membership(ownerId, client)).role === "member") {
          throw new AppError(409, "다른 사람의 공유 그룹에 있어요. 나간 뒤 초대할 수 있어요.");
        }
        await client.query("insert into fridge_private.share_groups (owner_id) values ($1) on conflict do nothing", [ownerId]);
        if (await memberCount(ownerId, client) >= SHARE_LIMITS.members) {
          throw new AppError(409, `공유 멤버는 ${SHARE_LIMITS.members}명까지예요.`);
        }
        const { rows: [recent] } = await client.query(`
          select count(*)::int as count from fridge_private.share_invites
          where owner_id = $1 and created_at > now() - interval '1 day'
        `, [ownerId]);
        if (recent.count >= SHARE_LIMITS.invitesPerDay) throw new AppError(429, "오늘은 초대 링크를 더 만들 수 없어요. 내일 다시 시도해 주세요.");
        await client.query(`
          update fridge_private.share_invites set revoked_at = now()
          where owner_id = $1 and used_at is null and revoked_at is null
        `, [ownerId]);
        const token = randomBytes(32).toString("base64url");
        const { rows: [invite] } = await client.query(`
          insert into fridge_private.share_invites (owner_id, token_hash, expires_at)
          values ($1, $2, now() + make_interval(hours => $3)) returning expires_at as "expiresAt"
        `, [ownerId, hashToken(token), SHARE_LIMITS.inviteHours]);
        return { token, expiresAt: invite.expiresAt };
      });
    },

    async cancelInvite(ownerId) {
      await query(`
        update fridge_private.share_invites set revoked_at = now()
        where owner_id = $1 and used_at is null and revoked_at is null
      `, [ownerId]);
    },

    /** 수락 전 확인: 누가 무엇을 공유하는지 */
    async previewInvite(memberId, token) {
      const invite = await findInvite(token, db);
      if (invite.owner_id === memberId) throw new AppError(400, "내가 만든 초대 링크예요. 함께할 사람에게 보내 주세요.");
      return {
        ownerName: invite.ownerName, fridge: invite.fridge, plan: invite.plan,
        memberCount: await memberCount(invite.owner_id),
      };
    },

    async acceptInvite(memberId, token) {
      return db.transaction(async (client) => {
        await client.query("select id from fridge_private.members where id = $1 for update", [memberId]);
        const invite = await findInvite(token, client, true);
        if (invite.owner_id === memberId) throw new AppError(400, "내가 만든 초대 링크예요. 함께할 사람에게 보내 주세요.");
        const { role, ownerId } = await membership(memberId, client);
        if (role === "member") {
          throw new AppError(409, ownerId === invite.owner_id
            ? "이미 이 공유 그룹에 있어요." : "이미 다른 공유 그룹에 있어요. 지금 그룹에서 나간 뒤 수락해 주세요.");
        }
        if (role === "owner" && await memberCount(memberId, client) > 0) {
          throw new AppError(409, "내 공유 그룹에 멤버가 있어요. 한 번에 한 그룹만 함께할 수 있어요.");
        }
        if (await memberCount(invite.owner_id, client) >= SHARE_LIMITS.members) {
          throw new AppError(409, `이 공유 그룹은 멤버가 ${SHARE_LIMITS.members}명이라 더 들어갈 수 없어요.`);
        }
        // 내가 만들어 둔 링크로는 아무도 내 그룹에 들어오지 못하게 해요.
        await client.query(`
          update fridge_private.share_invites set revoked_at = now()
          where owner_id = $1 and used_at is null and revoked_at is null
        `, [memberId]);
        await client.query("insert into fridge_private.share_members (member_id, owner_id) values ($1, $2)", [memberId, invite.owner_id]);
        await client.query("update fridge_private.share_invites set used_at = now(), used_by = $2 where id = $1", [invite.id, memberId]);
        return { ownerName: invite.ownerName };
      });
    },

    async leave(memberId) {
      const result = await query("delete from fridge_private.share_members where member_id = $1", [memberId]);
      if (!result.rowCount && !result.affectedRows) throw new AppError(409, "참여 중인 공유 그룹이 없어요.");
    },

    async removeMember(ownerId, memberId) {
      const result = await query("delete from fridge_private.share_members where member_id = $1 and owner_id = $2", [memberId, ownerId]);
      if (!result.rowCount && !result.affectedRows) throw new AppError(409, "공유 멤버가 바뀌었어요. 다시 확인해 주세요.");
    },

    /** 멤버가 보는 소유자의 냉장고·식단. 꺼진 범위는 보내지 않아요. */
    async sharedView(memberId) {
      const info = await activeGroup(memberId);
      if (info.role !== "member") throw new AppError(400, "내 냉장고와 식단은 내 화면에서 볼 수 있어요.");
      const row = await one("select draft, plan from fridge_private.members where id = $1", [info.ownerId]);
      const ingredients = Array.isArray(row?.draft?.ingredients) ? row.draft.ingredients : [];
      let plan = null;
      if (info.plan && Array.isArray(row?.plan?.days)) {
        const { history: _, suggestion: __, ...rest } = row.plan;
        plan = rest;
      }
      return {
        ownerName: info.ownerName, fridge: info.fridge, plan: info.plan,
        ingredients: info.fridge ? ingredients.map(({ name, quantity, expiry, estimated }) => ({ name, quantity, expiry, ...(estimated && { estimated }) })) : null,
        mealPlan: plan,
      };
    },

    /** 함께 먹을 때 적용할 사람들. 그룹이 없으면 나만이에요. */
    async diners(memberId) {
      const { role, ownerId } = await membership(memberId);
      if (role === "none") return [];
      const info = await group(ownerId);
      return info?.active ? people(ownerId) : [];
    },

    async messages(memberId) {
      const { ownerId } = await activeGroup(memberId);
      const { rows } = await query(`
        select m.id::text as id, m.body, m.meal, m.created_at as "createdAt", m.author_id = $1 as mine, a.display_name as author,
               (select count(*)::int from fridge_private.share_likes l where l.message_id = m.id) as likes,
               exists(select 1 from fridge_private.share_likes l where l.message_id = m.id and l.member_id = $1) as liked
        from fridge_private.share_messages m join fridge_private.members a on a.id = m.author_id
        where m.owner_id = $2 order by m.id desc limit $3
      `, [memberId, ownerId, SHARE_LIMITS.messagesShown]);
      return rows.reverse();
    },

    async postMessage(memberId, { body, meal }) {
      const { ownerId } = await activeGroup(memberId);
      const { rows: [recent] } = await query(`
        select count(*) filter (where created_at > now() - interval '1 minute')::int as minute, count(*)::int as day
        from fridge_private.share_messages where author_id = $1 and created_at > now() - interval '1 day'
      `, [memberId]);
      if (recent.minute >= SHARE_LIMITS.messagesPerMinute || recent.day >= SHARE_LIMITS.messagesPerDay) {
        throw new AppError(429, "메시지를 너무 자주 보냈어요. 잠시 후 다시 보내 주세요.");
      }
      const { rows: [row] } = await query(`
        insert into fridge_private.share_messages (owner_id, author_id, body, meal) values ($1, $2, $3, $4) returning id::text as id
      `, [ownerId, memberId, body, meal ? JSON.stringify(meal) : null]);
      return row.id;
    },

    async like(memberId, messageId, liked) {
      const { ownerId } = await activeGroup(memberId);
      const found = await one("select 1 from fridge_private.share_messages where id = $1 and owner_id = $2", [messageId, ownerId]);
      if (!found) throw new AppError(404, "메시지를 찾지 못했어요.");
      if (liked) {
        await query("insert into fridge_private.share_likes (message_id, member_id) values ($1, $2) on conflict do nothing", [messageId, memberId]);
      } else {
        await query("delete from fridge_private.share_likes where message_id = $1 and member_id = $2", [messageId, memberId]);
      }
    },

    /** 채팅에 첨부된 메뉴. 같은 그룹의 메시지만 읽어요. */
    async attachedMeal(memberId, messageId) {
      const info = await activeGroup(memberId);
      const row = await one("select meal from fridge_private.share_messages where id = $1 and owner_id = $2", [messageId, info.ownerId]);
      if (!row?.meal) throw new AppError(404, "첨부한 메뉴를 찾지 못했어요.");
      return { ...info, meal: row.meal };
    },
  };
}
