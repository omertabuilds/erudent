-- =====================================================================
-- Disciplines
--
-- Questions belong to a discipline. Math is the only live one; medicine is
-- seeded inactive. Duels and practice serve math questions only, so math
-- behavior is otherwise unchanged. Existing questions default to math.
-- =====================================================================

create table public.disciplines (id text primary key, name text not null, active boolean not null default false);

insert into public.disciplines (id, name, active) values ('math', 'Math', true), ('medicine', 'Medicine', false);

alter table public.disciplines enable row level security;

create policy "disciplines are readable" on public.disciplines for select to authenticated using (true);

revoke all on public.disciplines from public, anon, authenticated;
grant all on public.disciplines to service_role;
grant select on public.disciplines to authenticated;

alter table public.questions add column discipline text not null default 'math' references public.disciplines(id);

-- Ranked matches: ranked pool, math only.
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

-- Practice: practice pool, math only.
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

revoke all on function private.pick_questions(uuid, int, uuid[]), private.pick_practice_question(uuid, int) from public, anon, authenticated;
