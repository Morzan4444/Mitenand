-- Photos of receipts. The files are kept under UPLOAD_DIR/<household_id>/<file_id>.webp.
create table receipts (
  -- Chosen by the client, so that a repeated upload does not add a second photo. Unique per
  -- household only, like the ids of entries.
  id uuid not null,
  household_id uuid not null references households on delete cascade,
  entry_id uuid not null,
  -- Chosen by the server: file names never come from outside.
  file_id uuid not null unique,
  bytes integer not null check (bytes > 0),
  created_by uuid not null,
  created_at timestamptz not null,
  primary key (household_id, id),
  foreign key (household_id, entry_id) references entries (household_id, id) on delete cascade,
  foreign key (household_id, created_by) references memberships (household_id, id)
);
create index on receipts (household_id, entry_id);
alter table receipts enable row level security;
alter table receipts force row level security;
create policy household on receipts
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, delete on receipts to wgapp_app;
