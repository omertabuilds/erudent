-- =====================================================================
-- Disciplines
--
-- Every question belongs to one discipline. Math is the only one in play; others are
-- added by inserting a row here (one migration each), not by editing a check constraint,
-- so parallel branches (medicine, code, ...) merge without conflicts.
--
--   disciplines(id)        'math', ... — the list. Mirrors DISCIPLINES in src/lib/disciplines.ts.
--   questions.discipline   defaults to 'math', so every existing question and the Notion importer
--                          keep working unchanged.
--
-- Duels and practice only pick math questions until a discipline-aware queue exists (T-51),
-- so a non-math question can never show up in a math duel or math practice, even when active.
--
-- Written to be safe if another branch ships the same table/column first (if not exists,
-- on conflict do nothing).
-- =====================================================================

create table if not exists public.disciplines (
  id         text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  name       text not null,
  sort_order int  not null default 100,
  created_at timestamptz not null default now()
);

alter table public.disciplines enable row level security;
drop policy if exists "disciplines readable" on public.disciplines;
create policy "disciplines readable" on public.disciplines for select to anon, authenticated using (true);
grant select on public.disciplines to anon, authenticated;

insert into public.disciplines (id, name, sort_order) values ('math', 'Mathematics', 1)
on conflict (id) do nothing;

alter table public.questions
  add column if not exists discipline text not null default 'math' references public.disciplines(id);

create index if not exists questions_discipline_pool_tier
  on public.questions (discipline, pool, tier) where active;

-- Ranked + friend matches: math, ranked pool only. (Same as before, plus the discipline filter.)
create or replace function private.pick_questions(p_match uuid, p_tier int, p_users uuid[])
returns void language plpgsql set search_path = public, private, pg_temp as $$
declare
  i int;
  v_tier int;
  v_qid uuid;
begin
  for i in 1..3 loop
    v_tier := least(6, greatest(1, p_tier + i - 2));
    select q.id into v_qid
      from public.questions q
     where q.active and q.pool = 'ranked' and q.discipline = 'math' and q.tier = v_tier
       and q.id not in (select mq.question_id from public.match_questions mq where mq.match_id = p_match)
     order by exists (select 1 from public.seen_questions s
                       where s.question_id = q.id and s.user_id = any (p_users)),
              random()
     limit 1;
    if v_qid is null then
      raise exception 'no_questions_for_tier %', v_tier;
    end if;
    insert into public.match_questions (match_id, slot, question_id, points)
    values (p_match, (array['A','B','C'])[i], v_qid, i);
  end loop;
end
$$;

-- Practice: math, practice pool only. (Same as before, plus the discipline filter.)
create or replace function private.pick_practice_question(p_uid uuid, p_tier int)
returns uuid language sql security definer set search_path = public, private, pg_temp as $$
  select q.id
    from public.questions q
    left join lateral (
      select max(a.created_at) as last_at
        from public.practice_attempts a
       where a.user_id = p_uid and a.question_id = q.id) pa on true
   where q.active and q.pool = 'practice' and q.discipline = 'math' and q.tier = p_tier
   order by (pa.last_at is not null
             or exists (select 1 from public.seen_questions s where s.user_id = p_uid and s.question_id = q.id)),
            pa.last_at nulls first,
            random()
   limit 1;
$$;

revoke all on function
  private.pick_questions(uuid, int, uuid[]),
  private.pick_practice_question(uuid, int)
from public, anon, authenticated;
