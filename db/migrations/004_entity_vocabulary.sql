-- Phase 3 declared an entity vocabulary that disagreed with the design spec §7.2,
-- both PRDs and packages/shared: it dropped STACK_TRACE and invented VERSION. The
-- spec's five types win, and packages/shared is now the single source.
--
-- Postgres cannot remove a label from an enum, so the type is rebuilt. The whole
-- thing is guarded on VERSION still being present: runMigrations executes every file
-- on every boot, and rewriting a table on each start would be a slow surprise.
do $$
begin
  if exists (
    select 1 from pg_enum e
      join pg_type t on t.oid = e.enumtypid
     where t.typname = 'entity_type' and e.enumlabel = 'VERSION'
  ) then
    -- Version rows carry a type that no longer exists. They are cheap to lose: the
    -- corpus is re-seedable from fixtures/corpus, and no incident data uses them yet.
    execute 'delete from doc_entities where type::text = ''VERSION''';

    execute 'create type entity_type_next as enum
               (''ERROR_CODE'',''STACK_TRACE'',''FILE_PATH'',''API_ENDPOINT'',''SERVICE_NAME'')';
    execute 'alter table doc_entities
               alter column type type entity_type_next using type::text::entity_type_next';
    execute 'drop type entity_type';
    execute 'alter type entity_type_next rename to entity_type';
  end if;
end $$;
