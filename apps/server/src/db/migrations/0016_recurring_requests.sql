-- When a template was created, so that the oldest requests can be given up, see dropOldRequests. For
-- those that exist already it is the time of this migration.
alter table recurring_requests add column created_at timestamptz not null default now();
alter table recurring_requests alter column created_at drop default;
grant delete on recurring_requests to wgapp_app;
