-- 집밥노트 공유: 초대 링크, 공유 그룹, 채팅과 좋아요.
-- 기존 객체는 바꾸지 않고 새 테이블만 더해요.

-- 초대한 사람(소유자) 한 명이 그룹 하나를 가져요.
create table fridge_private.share_groups (
  owner_id uuid primary key references fridge_private.members on delete cascade,
  share_fridge boolean not null default true,
  share_plan boolean not null default true,
  created_at timestamptz not null default now()
);

-- 한 계정은 한 번에 한 그룹의 멤버예요.
create table fridge_private.share_members (
  member_id uuid primary key references fridge_private.members on delete cascade,
  owner_id uuid not null references fridge_private.share_groups on delete cascade,
  joined_at timestamptz not null default now(),
  check (member_id <> owner_id)
);
create index on fridge_private.share_members (owner_id);

-- 토큰 원문은 저장하지 않고 SHA-256 해시만 둬요.
create table fridge_private.share_invites (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references fridge_private.share_groups on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references fridge_private.members on delete set null,
  revoked_at timestamptz
);
create index on fridge_private.share_invites (owner_id, created_at);

create table fridge_private.share_messages (
  id bigint generated always as identity primary key,
  owner_id uuid not null references fridge_private.share_groups on delete cascade,
  author_id uuid not null references fridge_private.members on delete cascade,
  body text not null check (char_length(body) <= 300),
  meal jsonb,
  created_at timestamptz not null default now()
);
create index on fridge_private.share_messages (owner_id, id);
create index on fridge_private.share_messages (author_id, created_at);

create table fridge_private.share_likes (
  message_id bigint not null references fridge_private.share_messages on delete cascade,
  member_id uuid not null references fridge_private.members on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, member_id)
);
create index on fridge_private.share_likes (member_id);

revoke all on fridge_private.share_groups, fridge_private.share_members, fridge_private.share_invites,
  fridge_private.share_messages, fridge_private.share_likes from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'fridge_app') then
    grant select, insert, update, delete on fridge_private.share_groups, fridge_private.share_members,
      fridge_private.share_invites, fridge_private.share_messages, fridge_private.share_likes to fridge_app;
    execute format('grant usage, select on sequence %s to fridge_app',
      pg_get_serial_sequence('fridge_private.share_messages', 'id'));
  end if;
end;
$$;
