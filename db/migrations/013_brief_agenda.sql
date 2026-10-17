-- v2 step 8: what a meeting knew before it started. meetings.agenda (010) holds the
-- agenda as [{text, status, segmentIds}].
create table if not exists meeting_briefs (
  meeting_id    uuid primary key references meetings(id) on delete cascade,
  brief         jsonb not null,
  generated_at  timestamptz not null default now()
);

alter table meeting_briefs enable row level security;

drop policy if exists meeting_briefs_org_isolation on meeting_briefs;
create policy meeting_briefs_org_isolation on meeting_briefs
  using (exists (
    select 1 from meetings m
    where m.id = meeting_briefs.meeting_id
      and m.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
