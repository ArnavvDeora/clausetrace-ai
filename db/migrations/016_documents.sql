-- db/migrations/016_documents.sql
-- v2 step 12: documents join the team's memory, and conflicts are kept.
-- Enum values are only added here; one added in a transaction cannot be used until it commits.
alter type doc_source add value if not exists 'DOCUMENT';
alter type chunk_kind add value if not exists 'PASSAGE';

create table if not exists documents (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs(id) on delete cascade,
  filename      text not null,
  mime          text not null,
  bytes         integer not null,
  pages         integer null,
  passages      integer not null,
  content_hash  text not null,
  uploaded_at   timestamptz not null default now(),
  unique (org_id, content_hash)
);

-- Each passage is its own memory, owned by its document: deleting the document forgets it.
alter table knowledge_docs
  add column if not exists document_id uuid null references documents(id) on delete cascade;
create index if not exists knowledge_docs_document_idx on knowledge_docs (document_id);

create table if not exists memory_conflicts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs(id) on delete cascade,
  meeting_id      uuid not null references meetings(id) on delete cascade,
  decision        text not null,
  segment_ids     text[] not null default '{}',
  relation        text not null check (relation in ('contradicts', 'updates')),
  reason          text not null,
  against_doc_id  uuid not null references knowledge_docs(id) on delete cascade,
  created_at      timestamptz not null default now(),
  unique (meeting_id, decision, against_doc_id)
);
create index if not exists memory_conflicts_org_idx on memory_conflicts (org_id, created_at);

alter table documents enable row level security;
alter table memory_conflicts enable row level security;

drop policy if exists documents_org_isolation on documents;
create policy documents_org_isolation on documents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists memory_conflicts_org_isolation on memory_conflicts;
create policy memory_conflicts_org_isolation on memory_conflicts
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
