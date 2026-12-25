-- The shopping list. Removed items stay as a mark for a while, see purgeRemovedItems.
create table shopping_items (
  -- Chosen by the client, so that a repeated request does not add a second item. Unique per
  -- household only, like the ids of entries.
  id uuid not null,
  household_id uuid not null references households on delete cascade,
  name text not null,
  quantity text,
  added_by uuid not null,
  created_at timestamptz not null,
  checked_at timestamptz,
  checked_by uuid,
  removed_at timestamptz,
  primary key (household_id, id),
  foreign key (household_id, added_by) references memberships (household_id, id),
  foreign key (household_id, checked_by) references memberships (household_id, id),
  check ((checked_at is null) = (checked_by is null))
);
alter table shopping_items enable row level security;
alter table shopping_items force row level security;
create policy household on shopping_items
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
-- Only removed items are ever deleted.
grant select, insert, update, delete on shopping_items to wgapp_app;
