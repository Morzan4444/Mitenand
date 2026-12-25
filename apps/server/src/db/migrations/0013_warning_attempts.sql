-- When this person was first warned at this stage. A warning that did not arrive is replaced, but an
-- address that never works must not keep the household for ever.
alter table inactivity_warnings add column first_queued_at timestamptz;
update inactivity_warnings set first_queued_at = queued_at;
alter table inactivity_warnings alter column first_queued_at set not null;
