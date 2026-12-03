-- Tasks (spec 2026-12-02 §2). Additive: action_items is copied once, then left unread
-- and unwritten (tasks is the one store from here on; see the stage 2 plan, Decisions).
do $$ begin
  create type task_status as enum ('open', 'in_progress', 'done');
exception when duplicate_object then null; end $$;
do $$ begin
  create type task_source as enum ('meeting', 'manual');
exception when duplicate_object then null; end $$;

create table if not exists tasks (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references orgs(id) on delete cascade,
  title                text not null check (length(btrim(title)) > 0),
  assignee_user_id     uuid null references users(id) on delete set null,
  -- The owner as the notes said it ("Kabir"), kept when no member matched.
  owner_text           text null,
  due_date             date null,
  due_phrase           text null,
  status               task_status not null default 'open',
  meeting_id           uuid null references meetings(id) on delete cascade,
  segment_ids          text[] not null default '{}',
  github_issue_number  int null,
  github_issue_url     text null,
  source               task_source not null default 'manual',
  -- Set once, when the task is created from a bullet; never recomputed.
  notes_key            text null,
  -- The bullet's latest wording: what a reworded bullet and the meeting page match on.
  notes_text           text null,
  edited_by_user       boolean not null default false,
  created_by           uuid null references users(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index if not exists tasks_meeting_notes_key_idx on tasks (meeting_id, notes_key) where notes_key is not null;
create index if not exists tasks_org_status_idx on tasks (org_id, status);
create index if not exists tasks_org_assignee_idx on tasks (org_id, assignee_user_id);

alter table tasks enable row level security;
drop policy if exists tasks_org_isolation on tasks;
create policy tasks_org_isolation on tasks
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

-- The same owner rule as db/tasks.ts matchAssignee: full name, first name or alias,
-- case-insensitive; exactly one member, else null.
create or replace function copy_action_items_to_tasks() returns int language plpgsql as $$
declare n int;
begin
  insert into tasks (org_id, meeting_id, title, owner_text, assignee_user_id, due_date, status, segment_ids,
                     github_issue_number, github_issue_url, source, notes_key, notes_text, created_at, updated_at)
  select a.org_id, a.meeting_id, a.text, a.owner,
         (select (array_agg(distinct m.user_id))[1]
            from memberships m join users u on u.id = m.user_id
           where m.org_id = a.org_id and u.disabled_at is null
             and a.owner is not null and btrim(a.owner) <> ''
             and (lower(btrim(u.name)) = lower(btrim(a.owner))
                  or lower(split_part(btrim(u.name), ' ', 1)) = lower(btrim(a.owner))
                  or exists (select 1 from unnest(m.aliases) al where lower(btrim(al)) = lower(btrim(a.owner))))
          having count(distinct m.user_id) = 1),
         a.due, a.status::task_status, a.segment_ids, a.issue_number, a.issue_url,
         'meeting', 'legacy:' || a.id, a.text, a.created_at, a.created_at
    from action_items a
   where btrim(a.text) <> ''
     and not exists (select 1 from tasks t where t.meeting_id = a.meeting_id and t.notes_key = 'legacy:' || a.id);
  get diagnostics n = row_count;
  return n;
end $$;

select copy_action_items_to_tasks();
