create extension if not exists vector;
create extension if not exists pgcrypto;

do $$ begin
  create type incident_state as enum
    ('DETECTED','INVESTIGATING','MITIGATING','MONITORING','RESOLVED');
exception when duplicate_object then null; end $$;

create table if not exists orgs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists incidents (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs(id) on delete cascade,
  title              text not null,
  severity           text not null default 'SEV-3',
  state              incident_state not null default 'DETECTED',
  consent_message_id text,
  created_at         timestamptz not null default now(),
  closed_at          timestamptz,
  mttr_seconds       integer
);

create table if not exists transcript_segments (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id) on delete cascade,
  external_id text not null,
  speaker     text,
  text        text not null,
  is_final    boolean not null,
  ts          timestamptz not null,
  seq         text not null,
  created_at  timestamptz not null default now(),
  unique (incident_id, external_id)
);

create index if not exists transcript_segments_incident_seq_idx
  on transcript_segments (incident_id, seq);

alter table incidents            enable row level security;
alter table transcript_segments  enable row level security;

-- NOTE: policies are defined now so they never have to be retrofitted, but the
-- Phase 1 API connects as the table owner, and an owner bypasses RLS unless
-- `force row level security` is set. Phase 1 is NOT tenant-isolated; the auth
-- task in Phase 5 introduces a restricted role and adds FORCE.
drop policy if exists incidents_org_isolation on incidents;
create policy incidents_org_isolation on incidents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists segments_org_isolation on transcript_segments;
create policy segments_org_isolation on transcript_segments
  using (exists (
    select 1 from incidents i
    where i.id = transcript_segments.incident_id
      and i.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
