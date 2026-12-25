-- Mails for people who have confirmed their address go first, so that invented registrations cannot
-- keep them waiting.
alter table email_outbox
  drop constraint email_outbox_priority_check,
  add constraint email_outbox_priority_check check (priority in ('confirmed', 'account', 'notice')),
  -- When the link in the mail expires. Without it, nobody needs the mail or should read its text.
  add column expires_at timestamptz;
