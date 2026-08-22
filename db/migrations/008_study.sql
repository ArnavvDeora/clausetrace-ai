-- The MTTR study's event log (§7.6). Kept in the same database as everything else so
-- a session's events sit beside the incident it was about, and so the analysis reads
-- from the system rather than from a spreadsheet somebody maintained by hand.
create table if not exists study_sessions (
  id           uuid primary key default gen_random_uuid(),
  participant  text not null,
  -- 'control' (search box) or 'treatment' (the dashboard).
  condition    text not null,
  scenario     text not null,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  -- Asked before the answer is revealed, 1-5. Null until the session ends.
  confidence   integer,
  sus_score    numeric
);

create table if not exists study_events (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references study_sessions(id) on delete cascade,
  -- 'session_started' | 'search_issued' | 'match_opened' | 'answer_given'
  kind       text not null,
  -- The document's source_url for match_opened, the query for search_issued.
  payload    text,
  at         timestamptz not null default now()
);

create index if not exists study_events_session_at_idx on study_events (session_id, at);
