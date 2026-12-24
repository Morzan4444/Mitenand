-- Inside a household, only the people who live or lived there are visible.
alter table users enable row level security;
alter table users force row level security;
create policy household on users for select
  using (exists (
    select from memberships m
    where m.user_id = users.id
      and m.household_id = nullif(current_setting('app.household_id', true), '')::uuid
  ));

-- Shares are only ever inserted and deleted together with their entry's content.
revoke update on entry_shares from wgapp_app;

-- As before, but a change that moves a share to another entry checks both.
create or replace function check_entry_shares() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  new_entry uuid;
  old_entry uuid;
  broken uuid;
begin
  if tg_table_name = 'entries' then
    new_entry := new.id;
  else
    new_entry := new.entry_id;
    old_entry := old.entry_id;
  end if;
  select e.id into broken from entries e
    where ((e.household_id = new.household_id and e.id = new_entry)
        or (e.household_id = old.household_id and e.id = old_entry))
      and case e.kind when 'payment' then 0 else e.amount end <>
        (select coalesce(sum(s.amount), 0) from entry_shares s
         where s.household_id = e.household_id and s.entry_id = e.id)
    limit 1;
  if found then
    raise exception 'the shares of entry % do not add up to its amount', broken
      using errcode = 'check_violation';
  end if;
  return null;
end
$$;

-- The id of a template now comes from the client. Like the ids of entries it is unique per household
-- only: otherwise a clash would reveal that a template exists in another household.
alter table entries
  drop constraint entries_household_id_recurring_id_fkey,
  drop constraint entries_recurring_id_recurring_due_on_key;
alter table recurring_expenses
  drop constraint recurring_expenses_pkey,
  drop constraint recurring_expenses_household_id_id_key,
  add primary key (household_id, id),
  alter column id drop default;
alter table entries
  add foreign key (household_id, recurring_id) references recurring_expenses (household_id, id),
  add unique (household_id, recurring_id, recurring_due_on);

-- The ids of all templates ever created, with a hash of what was sent. Outlives the template, so that a repeated request neither
-- brings a deleted one back nor mistakes a changed one for another.
create table recurring_requests (
  household_id uuid not null references households on delete cascade,
  id uuid not null,
  content_hash text not null,
  primary key (household_id, id)
);
alter table recurring_requests enable row level security;
alter table recurring_requests force row level security;
create policy household on recurring_requests
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert on recurring_requests to wgapp_app;
