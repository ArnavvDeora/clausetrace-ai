-- v2: the core concept is a meeting, and an incident is one kind of meeting
-- (docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md §5). Foreign keys
-- and row-level-security policies follow a rename on their own: Postgres stores them
-- by object id, not by name.
alter table incidents rename to meetings;
alter policy incidents_org_isolation on meetings rename to meetings_org_isolation;

alter table transcript_segments rename column incident_id to meeting_id;
alter index transcript_segments_incident_seq_idx rename to transcript_segments_meeting_seq_idx;
alter table knowledge_docs rename column incident_id to meeting_id;
-- A document written back from a closed meeting, of any type, not only an incident.
alter type doc_source rename value 'INCIDENT' to 'MEETING';
alter table entities rename column incident_id to meeting_id;
alter index entities_incident_idx rename to entities_meeting_idx;
alter table redaction_log rename column incident_id to meeting_id;
alter table postmortems rename column incident_id to meeting_id;
alter index postmortems_incident_idx rename to postmortems_meeting_idx;
-- The lifecycle ledger keeps its name: it records the incident playbook's states.
alter table incident_state_transitions rename column incident_id to meeting_id;
alter index incident_state_transitions_incident_at_idx
  rename to incident_state_transitions_meeting_at_idx;

alter table meetings
  add column type text not null default 'brainstorm'
    check (type in ('incident', 'standup', 'planning', 'brainstorm')),
  add column type_source text not null default 'ai' check (type_source in ('ai', 'user')),
  add column type_confidence real null,
  add column started_by text null,
  add column agenda jsonb null,
  add column playbook_state jsonb null;

-- Everything recorded before v2 was opened as an incident, by a person.
update meetings set type = 'incident', type_source = 'user';

update knowledge_docs
   set source_url = 'meeting://' || substring(source_url from 12)
 where source_url like 'incident://%';
