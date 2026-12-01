-- Welcome message (WhatsApp, through 11za): the dashboard remembers who was sent it, when, by whom, and if it failed.
-- Run ONCE in Supabase > SQL Editor. It only adds empty columns; no member's data is changed. Safe to run twice.
alter table members
  add column if not exists welcome_sent_at timestamptz,
  add column if not exists welcome_sent_by text,
  add column if not exists welcome_status text,
  add column if not exists welcome_error text,
  add column if not exists welcome_attempt_at timestamptz;
