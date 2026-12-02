-- Accounts (spec 2026-12-02 §1). Additive: no existing table changes.
create extension if not exists citext;

do $$ begin
  create type member_role as enum ('owner', 'admin', 'member', 'viewer');
exception when duplicate_object then null; end $$;

create table if not exists users (
  id             uuid primary key default gen_random_uuid(),
  email          citext not null unique,
  name           text not null default '',
  -- scrypt$N$r$p$salt$hash; null until the person sets a password from a link.
  password_hash  text,
  -- Bumped on every password change: tokens carrying an older value stop working.
  token_version  int not null default 0,
  disabled_at    timestamptz,
  created_at     timestamptz not null default now()
);

create table if not exists memberships (
  user_id    uuid not null references users(id) on delete cascade,
  org_id     uuid not null references orgs(id) on delete cascade,
  role       member_role not null,
  -- Other names the transcript uses for this person ("Speaker 2", a Discord nick).
  aliases    text[] not null default '{}',
  joined_at  timestamptz not null default now(),
  primary key (user_id, org_id)
);
create index if not exists memberships_org_idx on memberships (org_id);

create table if not exists invites (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  email        citext not null,
  role         member_role not null check (role <> 'owner'),
  -- sha-256 of a random 32-byte token; the token itself is shown once and never stored.
  token_hash   text not null unique,
  invited_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  revoked_at   timestamptz
);
create index if not exists invites_pending_idx on invites (org_id)
  where accepted_at is null and revoked_at is null;

-- One-time set-password links: the root Owner's first password and admin reset links.
create table if not exists password_links (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  org_id      uuid not null references orgs(id) on delete cascade,
  token_hash  text not null unique,
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
