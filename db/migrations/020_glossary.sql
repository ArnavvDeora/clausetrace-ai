-- Glossary (spec 2026-12-02 §3). Additive: no existing table changes.
do $$ begin
  create type glossary_status as enum ('suggested', 'accepted', 'dismissed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type glossary_source as enum ('document', 'meeting', 'manual');
exception when duplicate_object then null; end $$;

create table if not exists glossary_terms (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  -- A keyterm is a term, not a sentence: the worker drops anything over 40 characters.
  term         text not null check (length(btrim(term)) between 1 and 40),
  -- How the ASR mishears it ("razor pay"); repaired to `term` in this team's meetings only.
  sounds_like  text[] not null default '{}',
  -- Suggestions are never accepted automatically.
  status       glossary_status not null default 'suggested',
  source       glossary_source not null,
  -- How many documents and meetings suggested it: accepted terms are sent in this order.
  uses         int not null default 1,
  created_by   uuid null references users(id) on delete set null,
  updated_at   timestamptz not null default now()
);
create unique index if not exists glossary_terms_org_term_key on glossary_terms (org_id, lower(term));
create index if not exists glossary_terms_accepted_idx on glossary_terms (org_id, uses desc) where status = 'accepted';

alter table glossary_terms enable row level security;

drop policy if exists glossary_terms_org_isolation on glossary_terms;
create policy glossary_terms_org_isolation on glossary_terms
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
