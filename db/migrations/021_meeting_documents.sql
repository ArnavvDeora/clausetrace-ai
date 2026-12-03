-- Documents attached to a meeting (spec 2026-12-02 §4). Additive only.
do $$ begin
  create type document_kind as enum ('policy', 'design', 'incident', 'runbook', 'plan', 'other');
exception when duplicate_object then null; end $$;

alter table documents add column if not exists kind document_kind not null default 'other';
-- Made by one model call on first attach; null until then, and after a failed call.
alter table documents add column if not exists summary text null;

create table if not exists meeting_documents (
  meeting_id   uuid not null references meetings(id) on delete cascade,
  document_id  uuid not null references documents(id) on delete cascade,
  -- Derived from the meeting on insert, for the same row-level policy every table has.
  org_id       uuid not null references orgs(id) on delete cascade,
  -- Null for the bot, a legacy link, or a person since removed.
  attached_by  uuid null references users(id) on delete set null,
  attached_at  timestamptz not null default now(),
  primary key (meeting_id, document_id)
);
create index if not exists meeting_documents_document_idx on meeting_documents (document_id);

alter table meeting_documents enable row level security;
drop policy if exists meeting_documents_org_isolation on meeting_documents;
create policy meeting_documents_org_isolation on meeting_documents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
