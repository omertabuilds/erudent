-- Medicine discipline. Not in play yet: duels and practice only pick math (see *_disciplines.sql).
insert into public.disciplines (id, name, sort_order) values ('medicine', 'Medicine', 3)
on conflict (id) do nothing;
