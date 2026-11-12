-- v2 step 10: the issue an action item became, so it is filed once and linked forever.
alter table action_items
  add column if not exists issue_number int null,
  add column if not exists issue_url text null;
