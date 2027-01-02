-- FORM VIEW, step 2: only looks. form_link_bhara must be 0 now.
select count(*) as members_total, count(form_url) as form_link_bhara from members;
