-- The household's to-do tasks.
create table tasks (
  -- Chosen by the client, so that a repeated request does not create a second task. Unique per
  -- household only, like the ids of entries.
  id uuid not null,
  household_id uuid not null references households on delete cascade,
  -- Counts changes of the content, but not whether it is done.
  version integer not null default 1,
  title text not null,
  note text not null default '',
  assignee_id uuid,
  due_on date,
  created_by uuid not null,
  created_at timestamptz not null,
  done_at timestamptz,
  done_by uuid,
  primary key (household_id, id),
  foreign key (household_id, assignee_id) references memberships (household_id, id),
  foreign key (household_id, created_by) references memberships (household_id, id),
  foreign key (household_id, done_by) references memberships (household_id, id),
  check ((done_at is null) = (done_by is null))
);
alter table tasks enable row level security;
alter table tasks force row level security;
create policy household on tasks
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, update, delete on tasks to wgapp_app;

-- The ids of the tasks that were created, also of deleted ones, with a hash of what was sent, like recurring_requests: a repeated
-- request neither brings a deleted task back nor mistakes a changed one for another. The oldest ones of
-- deleted tasks are given up at some point, see dropOldRequests.
create table task_requests (
  household_id uuid not null references households on delete cascade,
  id uuid not null,
  content_hash text not null,
  created_at timestamptz not null,
  primary key (household_id, id)
);
alter table task_requests enable row level security;
alter table task_requests force row level security;
create policy household on task_requests
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, delete on task_requests to wgapp_app;
