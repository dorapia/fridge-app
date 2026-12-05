alter table fridge_private.members
  add column ai_daily_limit integer check (ai_daily_limit between 1 and 1000000),
  add column ai_enabled boolean not null default true;

alter table fridge_private.member_usage
  add column admin_attempts bigint not null default 0 check (admin_attempts >= 0);

alter table fridge_private.global_usage
  add column admin_attempts bigint not null default 0 check (admin_attempts >= 0);

create function fridge_private.reserve_ai_attempt(
  p_member uuid, p_session uuid, p_user_limit integer, p_global_limit integer,
  p_admin boolean, p_mock boolean
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, fridge_private
as $$
declare
  v_member fridge_private.members%rowtype;
  v_day date;
  v_global integer;
  v_user integer;
begin
  -- Membership edits, deletion and reservations serialize on the same row.
  select * into v_member from members
    where id = p_member and status = 'approved' for update;
  if not found then return 'forbidden'; end if;

  -- A retry must still have a current session. The lock conflicts with logout.
  perform 1 from sessions
    where id = p_session and member_id = p_member and expires_at > clock_timestamp()
    for key share;
  if not found then return 'forbidden'; end if;
  if not v_member.ai_enabled then return 'suspended'; end if;
  if p_mock then return 'ok'; end if;

  v_day := (clock_timestamp() at time zone 'Asia/Seoul')::date;
  insert into global_usage (day) values (v_day) on conflict do nothing;
  select attempts into v_global from global_usage where day = v_day for update;
  delete from member_usage where day < v_day;

  -- The application vouches for the current session's verified Google role.
  if p_admin and v_member.provider = 'google' then
    insert into member_usage (day, identity_key, admin_attempts) values (v_day, v_member.identity_key, 1)
      on conflict (day, identity_key) do update set admin_attempts = member_usage.admin_attempts + 1;
    update global_usage set admin_attempts = admin_attempts + 1 where day = v_day;
    return 'ok';
  end if;

  if v_global >= p_global_limit then return 'global'; end if;
  select attempts into v_user from member_usage where day = v_day and identity_key = v_member.identity_key;
  if coalesce(v_user, 0) >= coalesce(v_member.ai_daily_limit, p_user_limit) then return 'member'; end if;
  insert into member_usage (day, identity_key, attempts) values (v_day, v_member.identity_key, 1)
    on conflict (day, identity_key) do update set attempts = member_usage.attempts + 1;
  update global_usage set attempts = attempts + 1 where day = v_day;
  return 'ok';
end;
$$;

revoke all on function fridge_private.reserve_ai_attempt(uuid, uuid, integer, integer, boolean, boolean) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'fridge_app') then
    grant execute on function fridge_private.reserve_ai_attempt(uuid, uuid, integer, integer, boolean, boolean) to fridge_app;
  end if;
end;
$$;
