-- v2 step 3: rolling notes, and the decisions and action items memory is built from
-- (spec §5). segment_ids are transcript external ids, which are strings.
create table if not exists meeting_notes (
  meeting_id  uuid primary key references meetings(id) on delete cascade,
  version     int not null,
  notes       jsonb not null,
  updated_at  timestamptz not null default now()
);

create table if not exists decisions (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  meeting_id     uuid not null references meetings(id) on delete cascade,
  text           text not null,
  segment_ids    text[] not null default '{}',
  made_by        text null,
  superseded_by  uuid null references decisions(id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (meeting_id, text)
);

create table if not exists action_items (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs(id) on delete cascade,
  meeting_id         uuid not null references meetings(id) on delete cascade,
  text               text not null,
  owner              text null,
  due                date null,
  status             text not null default 'open' check (status in ('open', 'done')),
  closed_in_meeting  uuid null references meetings(id) on delete set null,
  segment_ids        text[] not null default '{}',
  created_at         timestamptz not null default now(),
  unique (meeting_id, text)
);

alter table meeting_notes enable row level security;
alter table decisions enable row level security;
alter table action_items enable row level security;

drop policy if exists meeting_notes_org_isolation on meeting_notes;
create policy meeting_notes_org_isolation on meeting_notes
  using (exists (
    select 1 from meetings m
    where m.id = meeting_notes.meeting_id
      and m.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));

drop policy if exists decisions_org_isolation on decisions;
create policy decisions_org_isolation on decisions
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists action_items_org_isolation on action_items;
create policy action_items_org_isolation on action_items
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
