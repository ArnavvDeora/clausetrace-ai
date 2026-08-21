-- Append-only record of every incident state change. `incidents.state` keeps the
-- current value for the read path; this table is what makes `since` a fact and what
-- the MTTR study reads time-in-state from. Both are written in one transaction, so
-- they cannot disagree.
create table if not exists incident_state_transitions (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id) on delete cascade,
  state       incident_state not null,
  actor       text,
  at          timestamptz not null default now()
);

create index if not exists incident_state_transitions_incident_at_idx
  on incident_state_transitions (incident_id, at desc);
