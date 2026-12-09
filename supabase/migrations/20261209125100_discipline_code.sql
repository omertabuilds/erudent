-- Code discipline. Not in play yet: duels and practice only pick math (see *_disciplines.sql).
-- Code problems don't live in public.questions: they have their own tables (*_code_problems.sql).
insert into public.disciplines (id, name, sort_order) values ('code', 'Code', 2)
on conflict (id) do nothing;
