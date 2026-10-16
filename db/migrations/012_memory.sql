-- v2 step 4a: every meeting type becomes memory (spec §4.1, §5). Enum values are only
-- added here; this file runs as one transaction, and a value added in a transaction
-- cannot be used until it commits.
alter type chunk_kind add value if not exists 'SUMMARY';
alter type chunk_kind add value if not exists 'DECISION';
alter type doc_source add value if not exists 'DECISION';

create table if not exists meeting_summaries (
  meeting_id    uuid primary key references meetings(id) on delete cascade,
  playbook      text not null,
  summary       text not null,
  notes         jsonb not null,
  generated_by  text not null check (generated_by in ('llm', 'template_fallback')),
  generated_at  timestamptz not null default now()
);

alter table meeting_summaries enable row level security;

drop policy if exists meeting_summaries_org_isolation on meeting_summaries;
create policy meeting_summaries_org_isolation on meeting_summaries
  using (exists (
    select 1 from meetings m
    where m.id = meeting_summaries.meeting_id
      and m.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
