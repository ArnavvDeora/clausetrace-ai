create table if not exists postmortems (
  id                uuid primary key default gen_random_uuid(),
  -- One per incident. This is what makes an at-least-once closure job safe to redeliver.
  incident_id       uuid not null unique references incidents(id) on delete cascade,
  summary           text not null,
  -- Not in §4.5, added deliberately: knowledge_docs matches on symptoms, and reusing
  -- the summary would put the problem and the fix in one embedding.
  symptoms          text not null,
  root_cause        text not null,
  resolution        text not null,
  timeline          jsonb not null default '[]'::jsonb,
  action_items      jsonb not null default '[]'::jsonb,
  affected_services jsonb not null default '[]'::jsonb,
  -- 'llm' | 'template_fallback', so evaluation can separate the two paths.
  generated_by      text not null,
  generated_at      timestamptz not null default now()
);

create index if not exists postmortems_incident_idx on postmortems (incident_id);

alter table postmortems enable row level security;

drop policy if exists postmortems_org_isolation on postmortems;
create policy postmortems_org_isolation on postmortems
  using (exists (
    select 1 from incidents i
    where i.id = postmortems.incident_id
      and i.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));
