-- Sprint pace
--
--   sprint_pace(preset, against, settings)   signed in   Your own pace curve: correct answers so far at
--                                                        each second of the run, 0 to durationSec.
--
-- 'pb' is your best verified run (zetamac only, null for custom). 'avg10' is the average of your last
-- 10 verified runs, or of however many there are. Null when there is no run to pace against.
-- Only runs with the same preset and settings count. Zetamac ignores the settings argument.
--
-- Security definer skips row level security, so every query on sprint_runs filters on the caller.

create function public.sprint_pace(p_preset text, p_against text, p_settings jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_target jsonb;
  v_runs uuid[];
  v_duration int;
  v_curve jsonb;
begin
  if p_preset is null or p_preset not in ('zetamac', 'custom') then
    raise exception 'invalid_preset';
  end if;
  if p_against is null or p_against not in ('pb', 'avg10') then
    raise exception 'invalid_against';
  end if;

  if p_preset = 'zetamac' then
    -- Must match DEFAULT_SPRINT_SETTINGS in src/lib/sprint.ts.
    v_target := '{"durationSec": 120, "ops": {
      "add": {"aMin": 2, "aMax": 100, "bMin": 2, "bMax": 100},
      "sub": {"aMin": 2, "aMax": 100, "bMin": 2, "bMax": 100},
      "mul": {"aMin": 2, "aMax": 12, "bMin": 2, "bMax": 100},
      "div": {"aMin": 2, "aMax": 12, "bMin": 2, "bMax": 100}}}'::jsonb;
  else
    if p_settings is null or p_settings = 'null'::jsonb then
      raise exception 'invalid_settings';
    end if;
    if p_against = 'pb' then return null; end if;
    v_target := p_settings;
  end if;

  if p_against = 'pb' then
    select array_agg(r.id) into v_runs
      from (select id from sprint_runs
             where user_id = uid and status = 'verified' and preset = p_preset and settings = v_target
             order by score desc, submitted_at asc nulls last, started_at, id
             limit 1) r;
  else
    select array_agg(r.id) into v_runs
      from (select id from sprint_runs
             where user_id = uid and status = 'verified' and preset = p_preset and settings = v_target
             order by submitted_at desc nulls last, started_at desc, id
             limit 10) r;
  end if;

  -- Before reading durationSec: past this point the settings are those of a stored run, not junk.
  if v_runs is null then return null; end if;
  v_duration := (v_target->>'durationSec')::numeric::int;

  -- An answer counts from the first whole second at or after it, never at 0. Dividing by the number
  -- of runs, not by the runs with answers, is what makes an empty run count as 0.
  with per_second as (
    select greatest(ceil(a.t_ms / 1000.0)::int, 1) as s, count(*) as n
      from sprint_answers a
     where a.run_id = any (v_runs) and a.correct
     group by 1
  ), curve as (
    select g.s, coalesce(sum(p.n) over (order by g.s), 0) as total
      from generate_series(0, v_duration) as g(s)
      left join per_second p on p.s = g.s
  )
  select jsonb_agg(case when p_against = 'pb' then total else round(total / cardinality(v_runs), 2) end order by s)
    into v_curve
    from curve;
  return v_curve;
end
$$;

revoke all on function public.sprint_pace(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.sprint_pace(text, text, jsonb) to authenticated, service_role;
