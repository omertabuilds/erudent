-- Sprint stats
--
--   sprint_stats(preset)   signed in   Your own Sprint stats: best run, average of the last 10, number of
--                                      runs, score trend, speed per operation, slowest problems.
--
-- Only your verified runs count. A null preset means all of them.
-- 'Last N' goes by ended_at, then id. A run with no ended_at counts as the oldest.
-- The best run is for zetamac only: scores of custom runs don't compare.
--
-- Security definer skips row level security, so every query on sprint_runs filters on the caller, and
-- answers are only reached through those runs.

create function public.sprint_stats(p_preset text default null)
returns jsonb language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_stats jsonb;
begin
  if p_preset is not null and p_preset not in ('zetamac', 'custom') then
    raise exception 'invalid_preset';
  end if;

  with runs as (
    -- n = 1 is the newest run.
    select id, score, ended_at, row_number() over (order by ended_at desc nulls last, id desc) as n
      from sprint_runs
     where user_id = uid and status = 'verified' and (p_preset is null or preset = p_preset)
  ), timed as (
    -- Time on each problem. Over every answer of the run, so don't filter on correct, op or display
    -- here: a left-out answer's time would end up in the next problem's.
    select r.n, a.problem_index, a.correct, a.op, a.display,
           a.t_ms - lag(a.t_ms, 1, 0) over (partition by a.run_id order by a.problem_index) as ms
      from runs r
      join sprint_answers a on a.run_id = r.id
  ), per_op as (
    select o.op, count(t.ms) as total, round(avg(t.ms)) as avg_ms
      from unnest(array['add', 'sub', 'mul', 'div']) as o(op)
      left join timed t on t.op = o.op and t.correct
     group by o.op
  ), slow as (
    select display, ms, n, problem_index
      from timed
     where n <= 10 and correct and display is not null
     order by ms desc, n, problem_index
     limit 5
  )
  select jsonb_build_object(
    'pb', (select jsonb_build_object('score', score, 'runId', id, 'date', ended_at)
             from runs
            where p_preset = 'zetamac'
            order by score desc, ended_at asc nulls last, id
            limit 1),
    'last10Avg', (select round(avg(score), 2) from runs where n <= 10),
    'totalRuns', (select count(*) from runs),
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('date', ended_at, 'score', score) order by n desc), '[]'::jsonb)
                from runs
               where n <= 50),
    'perOp', (select jsonb_object_agg(op, jsonb_build_object('count', total, 'avgMs', avg_ms)) from per_op),
    'slowest', (select coalesce(jsonb_agg(jsonb_build_object('display', display, 'ms', ms)
                                          order by ms desc, n, problem_index), '[]'::jsonb)
                  from slow)
  ) into v_stats;
  return v_stats;
end
$$;

revoke all on function public.sprint_stats(text) from public, anon, authenticated;
grant execute on function public.sprint_stats(text) to authenticated, service_role;
