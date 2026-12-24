-- How many bytes all receipts of the server take, so that a limit can be checked without adding them
-- up. Whoever changes receipts holds the only row until the end of the transaction. That comes after
-- the lock on the household and shortly before the commit, so it neither deadlocks nor lasts long.
create table storage_usage (
  id boolean primary key default true check (id),
  receipt_bytes bigint not null check (receipt_bytes >= 0)
);
-- One number, which says nothing about a single household.
grant select on storage_usage to wgapp_app;

-- Runs as the owner, because the app itself may not write the number. Rows of receipts are never
-- updated: the app has no right to do so.
create function count_receipt_bytes() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  changed bigint;
begin
  select sum(bytes) into changed from changed_receipts;
  -- Nothing to wait for if an entry without photos is deleted.
  if changed is not null then
    update storage_usage
    set receipt_bytes = receipt_bytes + case tg_op when 'INSERT' then changed else -changed end;
  end if;
  return null;
end
$$;

-- Creating the triggers locks the table, so that nothing is missed in between.
create trigger count_added after insert on receipts
  referencing new table as changed_receipts for each statement execute function count_receipt_bytes();
create trigger count_removed after delete on receipts
  referencing old table as changed_receipts for each statement execute function count_receipt_bytes();
insert into storage_usage (receipt_bytes) select coalesce(sum(bytes), 0) from receipts;
