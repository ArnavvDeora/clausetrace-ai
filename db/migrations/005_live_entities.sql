create table if not exists entities (
  id              uuid primary key default gen_random_uuid(),
  incident_id     uuid not null references incidents(id) on delete cascade,
  type            entity_type not null,
  canonical_value text not null,
  raw_value       text not null,
  confidence      real,
  created_at      timestamptz not null default now(),
  -- Dedupe in the schema: the pipeline sees the same entity in segment after segment.
  unique (incident_id, type, canonical_value)
);

create table if not exists entity_mentions (
  id         uuid primary key default gen_random_uuid(),
  entity_id  uuid not null references entities(id) on delete cascade,
  segment_id uuid not null references transcript_segments(id) on delete cascade,
  char_start integer not null,
  char_end   integer not null,
  -- The same entity in the same place is one mention, however many times it is seen.
  unique (entity_id, segment_id, char_start, char_end)
);

-- Kind and count only. A log that records what it redacted is not a redaction.
create table if not exists redaction_log (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id) on delete cascade,
  kind        text not null,
  count       integer not null,
  created_at  timestamptz not null default now()
);

create index if not exists entities_incident_idx on entities (incident_id);
create index if not exists entity_mentions_segment_idx on entity_mentions (segment_id);

alter table entities enable row level security;
alter table entity_mentions enable row level security;
alter table redaction_log enable row level security;

drop policy if exists entities_org_isolation on entities;
create policy entities_org_isolation on entities
  using (exists (
    select 1 from incidents i
    where i.id = entities.incident_id
      and i.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
