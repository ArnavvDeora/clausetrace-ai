-- v2 step 9: where a meeting is held. platform is 'discord', 'zoom' or 'recall' (Meet,
-- Teams); external_id is that platform's handle for the call: Zoom's meeting uuid, or
-- Recall's bot id. Unique together, so a redelivered webhook finds the meeting it
-- already opened instead of opening a second.
alter table meetings
  add column if not exists platform text null,
  add column if not exists external_id text null;

create unique index if not exists meetings_platform_external
  on meetings (platform, external_id)
  where external_id is not null;
