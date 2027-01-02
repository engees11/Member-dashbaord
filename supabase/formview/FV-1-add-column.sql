-- FORM VIEW, step 1: one new EMPTY column for the paper form path. No member's data changes. Safe to run twice.
-- It keeps a private storage path (forms/91XXXXXXXXXX.jpg), never a public link.
alter table members add column if not exists form_url text;
