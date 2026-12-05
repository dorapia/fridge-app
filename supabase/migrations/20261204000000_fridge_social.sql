create schema fridge_private;
revoke all on schema fridge_private from public;

create table fridge_private.members (
  id uuid primary key default gen_random_uuid(),
  identity_key text not null unique,
  provider text not null check (provider in ('google', 'kakao', 'naver')),
  display_name text not null,
  revocation text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'blocked')),
  created_at timestamptz not null default now(),
  draft jsonb not null default '{}',
  plan jsonb
);
create table fridge_private.sessions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references fridge_private.members on delete cascade,
  expires_at timestamptz not null
);
create index on fridge_private.sessions (member_id);
create index on fridge_private.sessions (expires_at);

-- No foreign key: deleting a membership must not reset today's quota.
create table fridge_private.member_usage (
  day date not null,
  identity_key text not null,
  attempts integer not null default 0 check (attempts >= 0),
  primary key (day, identity_key)
);
create table fridge_private.global_usage (
  day date primary key,
  attempts integer not null default 0 check (attempts >= 0)
);

create function fridge_private.reserve_attempt(p_member uuid, p_user_limit integer, p_global_limit integer)
returns text
language plpgsql
set search_path = pg_catalog, fridge_private
as $$
declare
  v_day date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
  v_identity text;
  v_global integer;
  v_user integer;
begin
  select identity_key into v_identity from members
    where id = p_member and status = 'approved' for update;
  if not found then return 'forbidden'; end if;

  insert into global_usage (day) values (v_day) on conflict do nothing;
  select attempts into v_global from global_usage where day = v_day for update;
  delete from member_usage where day < v_day;
  if v_global >= p_global_limit then return 'global'; end if;

  select attempts into v_user from member_usage where day = v_day and identity_key = v_identity;
  if coalesce(v_user, 0) >= p_user_limit then return 'member'; end if;
  insert into member_usage (day, identity_key, attempts) values (v_day, v_identity, 1)
    on conflict (day, identity_key) do update set attempts = member_usage.attempts + 1;
  update global_usage set attempts = attempts + 1 where day = v_day;
  return 'ok';
end;
$$;
revoke all on all functions in schema fridge_private from public;
revoke all on all tables in schema fridge_private from public;
