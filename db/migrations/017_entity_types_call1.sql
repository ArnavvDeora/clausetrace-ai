-- Call 1 widened the entity vocabulary beyond incident vocabulary: a planning call
-- names technologies, metrics, quantities, versions, instance types and HTTP statuses.
-- Additive: ADD VALUE IF NOT EXISTS is a no-op on re-run, and 004's rebuild (which
-- dropped VERSION) has already run by the time this file does.
alter type entity_type add value if not exists 'TECH';
alter type entity_type add value if not exists 'IDENTIFIER';
alter type entity_type add value if not exists 'METRIC';
alter type entity_type add value if not exists 'QUANTITY';
alter type entity_type add value if not exists 'VERSION';
alter type entity_type add value if not exists 'INSTANCE';
alter type entity_type add value if not exists 'HTTP_STATUS';
