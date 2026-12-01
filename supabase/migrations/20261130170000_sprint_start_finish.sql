-- =====================================================================
-- Sprint: start a run, and save its result
--
--   sprint_start(user, seed, settings, preset,        server only   Opens a pending run for the player and
--                duration_sec)                                      expires their older pending ones. Returns
--                                                                   {id, started_at}. At most 60 starts in any
--                                                                   hour, whatever became of the runs.
--                                                                   Errors: no_profile, rate_limited.
--   sprint_finish(user, run, status, score, reason,   server only   Closes the player's pending run as verified
--                 keylog, client_meta, answers)                     or rejected and saves its answers. Returns
--                                                                   {is_pb}. Errors: invalid_status,
--                                                                   invalid_answers, run_not_found,
--                                                                   run_not_pending.
--
-- Any other bad value fails on the tables' own constraints. An error undoes the whole call: a refused start
-- expires nothing, and one bad answer saves neither the result nor the other answers.
--
-- Only service_role may execute these. Security definer skips row level security (RLS) and p_user is
-- trusted, so the server must verify who the caller is before passing it.
--
-- Locking order: the player's profile row first, then the run, in both functions. Taking them in opposite
-- orders could deadlock a start against a finish. The profile lock makes one player's calls take turns, so
-- two starts can't both leave a pending run or slip past the limit, and two finishes can't both claim the
-- same PB. Each lock is its own statement: the reads after it then see what the other call committed.
--
-- For erudent-dev. Must not be pushed to prod as part of this ticket.
-- =====================================================================

create function public.sprint_start(p_user uuid, p_seed text, p_settings jsonb, p_preset text, p_duration_sec int)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_id uuid;
  v_started_at timestamptz;
begin
  perform 1 from profiles where id = p_user for update;
  if not found then raise exception 'no_profile'; end if;

  if (select count(*) from sprint_runs
       where user_id = p_user and started_at > now() - interval '1 hour') >= 60 then
    raise exception 'rate_limited';
  end if;

  update sprint_runs set status = 'expired', ended_at = now()
   where user_id = p_user and status = 'pending';

  insert into sprint_runs (user_id, seed, settings, preset, duration_sec)
  values (p_user, p_seed, p_settings, p_preset, p_duration_sec)
  returning id, started_at into v_id, v_started_at;

  return jsonb_build_object('id', v_id, 'started_at', v_started_at);
end
$$;

create function public.sprint_finish(
  p_user uuid, p_run uuid, p_status text, p_score int, p_reason text,
  p_keylog jsonb, p_client_meta jsonb, p_answers jsonb
)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  -- A JSON null is not a SQL null, so turn it into one before coalescing.
  v_answers jsonb := coalesce(nullif(p_answers, 'null'::jsonb), '[]'::jsonb);
  v_run sprint_runs;
  v_best int;
begin
  if p_status is null or p_status not in ('verified', 'rejected') then
    raise exception 'invalid_status';
  end if;
  if jsonb_typeof(v_answers) <> 'array' then
    raise exception 'invalid_answers';
  end if;

  perform 1 from profiles where id = p_user for update;
  if not found then raise exception 'run_not_found'; end if;

  select * into v_run from sprint_runs where id = p_run and user_id = p_user for update;
  if not found then raise exception 'run_not_found'; end if;
  if v_run.status <> 'pending' then raise exception 'run_not_pending'; end if;

  select max(score) into v_best
    from sprint_runs
   where user_id = p_user and id <> p_run and status = 'verified' and preset = 'zetamac';

  update sprint_runs
     set status = p_status,
         score = p_score,
         reject_reason = case when p_status = 'rejected' then p_reason end,
         submitted_at = now(),
         ended_at = now(),
         keylog = coalesce(nullif(p_keylog, 'null'::jsonb), '[]'::jsonb),
         client_meta = coalesce(nullif(p_client_meta, 'null'::jsonb), '{}'::jsonb)
   where id = p_run;

  -- No "on conflict" and no exception handler: a bad answer must fail the whole call.
  insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms, op, display)
  select p_run, a.problem_index, a.typed_value, a.correct, a.t_ms, a.op, a.display
    from jsonb_to_recordset(v_answers)
      as a(problem_index int, typed_value text, correct boolean, t_ms int, op text, display text);

  return jsonb_build_object('is_pb',
    p_status = 'verified' and v_run.preset = 'zetamac' and p_score > 0 and p_score > coalesce(v_best, 0));
end
$$;

revoke all on function public.sprint_start(uuid, text, jsonb, text, int) from public, anon, authenticated;
revoke all on function public.sprint_finish(uuid, uuid, text, int, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.sprint_start(uuid, text, jsonb, text, int) to service_role;
grant execute on function public.sprint_finish(uuid, uuid, text, int, text, jsonb, jsonb, jsonb) to service_role;
