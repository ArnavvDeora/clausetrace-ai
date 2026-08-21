-- Which documents count as "the relevant prior incident" for each scenario. Written
-- before the study runs, so relevance cannot be decided after seeing where people
-- happened to click.
create table if not exists study_relevance (
  scenario   text not null,
  source_url text not null,
  primary key (scenario, source_url)
);
