do $$ begin
  create type doc_source as enum ('MINED_PUBLIC','SYNTHETIC','AUTHORED','INCIDENT');
exception when duplicate_object then null; end $$;

do $$ begin
  create type chunk_kind as enum ('SYMPTOMS','ROOT_CAUSE','RESOLUTION','TIMELINE');
exception when duplicate_object then null; end $$;

-- Shared by doc_entities now and by the live `entities` table in Phase 4, so it
-- is declared here rather than alongside either one.
do $$ begin
  create type entity_type as enum
    ('ERROR_CODE','FILE_PATH','API_ENDPOINT','SERVICE_NAME','VERSION');
exception when duplicate_object then null; end $$;

create table if not exists knowledge_docs (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid null references orgs(id) on delete cascade,  -- NULL = global seed corpus
  source            doc_source not null,
  title             text not null,
  symptoms          text not null,
  root_cause        text not null,
  resolution        text not null,
  timeline          jsonb,
  affected_services jsonb,
  source_url        text,
  content_hash      text,
  incident_id       uuid null references incidents(id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (source_url)
);

create table if not exists knowledge_chunks (
  id        uuid primary key default gen_random_uuid(),
  doc_id    uuid not null references knowledge_docs(id) on delete cascade,
  kind      chunk_kind not null,
  text      text not null,
  embedding vector(384) not null,
  tsv       tsvector generated always as (to_tsvector('english', text)) stored
);

create table if not exists doc_entities (
  doc_id          uuid not null references knowledge_docs(id) on delete cascade,
  type            entity_type not null,
  canonical_value text not null,
  idf             real not null,
  primary key (doc_id, type, canonical_value)
);

create index if not exists knowledge_chunks_embedding_idx
  on knowledge_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists knowledge_chunks_tsv_idx
  on knowledge_chunks using gin (tsv);
-- The entity arm looks up (type, canonical_value) and rolls up to doc_id.
create index if not exists doc_entities_lookup_idx
  on doc_entities (type, canonical_value);

alter table knowledge_docs enable row level security;

-- The seed corpus (org_id is null) is readable by every org; incident-derived
-- documents stay private to the org that produced them. As in 001, the Phase 3
-- api connects as the table owner and so bypasses this until Phase 5 adds FORCE.
drop policy if exists knowledge_docs_visibility on knowledge_docs;
create policy knowledge_docs_visibility on knowledge_docs
  using (
    org_id is null
    or org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  );
