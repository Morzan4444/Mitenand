-- Work inside a household runs as this role, because the owner of the database bypasses row-level
-- security. Roles belong to the whole PostgreSQL server: another database, or another migration
-- running at the same time, may already have created it.
do $$
begin
  if not (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) then
    raise exception 'the database user needs SUPERUSER or BYPASSRLS';
  end if;
  -- If it exists, for example from database/create-user.sh, this user needs no right to create roles.
  if not exists (select from pg_roles where rolname = 'wgapp_app') then
    begin
      create role wgapp_app nologin;
    exception when duplicate_object or unique_violation then
      null;
    end;
  end if;
  if not pg_has_role(current_user, 'wgapp_app', 'set') then
    execute format('grant wgapp_app to %I', current_user);
  end if;
end
$$;
grant usage on schema public to wgapp_app;
-- Members see each other's names, but never addresses or password hashes.
grant select (id, name) on users to wgapp_app;

create table households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  currency text not null default 'CHF' check (currency in ('CHF', 'EUR', 'USD', 'GBP')),
  timezone text not null default 'Europe/Zurich',
  last_activity_at timestamptz not null
);
alter table households enable row level security;
alter table households force row level security;
create policy household on households
  using (id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, update on households to wgapp_app;

create table memberships (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  user_id uuid not null references users,
  role text not null check (role in ('admin', 'member')),
  joined_on date not null,
  -- The last day in the household.
  left_on date,
  closed_at timestamptz,
  -- Target for foreign keys that include the household.
  unique (household_id, id),
  check (left_on >= joined_on),
  check (closed_at is null or left_on is not null)
);
create unique index on memberships (household_id, user_id) where left_on is null;
create index on memberships (user_id);
alter table memberships enable row level security;
alter table memberships force row level security;
create policy household on memberships
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, update on memberships to wgapp_app;

create table invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  -- Readable, unlike session tokens: admins must be able to show and share the link again.
  code text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index on invites (household_id);
alter table invites enable row level security;
alter table invites force row level security;
create policy household on invites
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, update on invites to wgapp_app;
