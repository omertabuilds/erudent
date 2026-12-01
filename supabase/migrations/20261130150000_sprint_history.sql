-- Sprint history
--
--   get_sprint_runs(cursor)   signed in   Your own ended runs (verified, rejected, expired), newest first,
--                                         20 per page: {runs, cursor}.
--
-- Each run is {date, score, preset, status, settings}. settings is null unless the preset is custom.
-- Pass the returned cursor to get the next page. A null cursor means there are no more runs.
-- Callers shouldn't look inside it: it's base64 of '<ended_at>|<id>' for the last run on the page.
--
-- Timestamps are written out in UTC with microseconds, so neither the dates nor the cursor depend on
-- the session's TimeZone or DateStyle, and no run is skipped or repeated between pages.
--
-- Security definer skips row level security, so the query on sprint_runs filters on the caller.

create function public.get_sprint_runs(p_cursor text default null)
returns jsonb language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  c_format constant text := 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
  v_parts text[];
  v_ended_at timestamptz;
  v_id uuid;
  v_runs jsonb;
  v_cursor text;
begin
  if p_cursor is not null then
    begin
      v_parts := regexp_match(
        convert_from(decode(p_cursor, 'base64'), 'UTF8'),
        '^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z)\|'
        '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
      if v_parts is null then
        raise exception 'invalid_cursor';
      end if;
      v_ended_at := v_parts[1]::timestamptz;
      v_id := v_parts[2]::uuid;
    exception when others then
      -- Bad base64, invalid UTF-8, a NUL byte, an impossible date: all the same to the caller.
      raise exception 'invalid_cursor';
    end;
  end if;

  -- The 21st row is only there to tell whether another page follows.
  with page as (
    select r.*, row_number() over (order by r.ended_at desc, r.id desc) as n
      from (select id, ended_at, score, preset, status, settings
              from sprint_runs
             where user_id = uid
               and status in ('verified', 'rejected', 'expired')
               and ended_at is not null
               and (p_cursor is null or (ended_at, id) < (v_ended_at, v_id))
             order by ended_at desc, id desc
             limit 21) r
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', to_char(ended_at at time zone 'UTC', c_format),
           'score', score,
           'preset', preset,
           'status', status,
           'settings', case when preset = 'custom' then settings end
         ) order by n) filter (where n <= 20), '[]'::jsonb),
         case when count(*) > 20 then
           -- encode() breaks lines every 76 characters.
           replace(encode(convert_to(
             max(to_char(ended_at at time zone 'UTC', c_format) || '|' || id) filter (where n = 20),
             'UTF8'), 'base64'), E'\n', '')
         end
    into v_runs, v_cursor
    from page;

  return jsonb_build_object('runs', v_runs, 'cursor', v_cursor);
end
$$;

revoke all on function public.get_sprint_runs(text) from public, anon, authenticated;
grant execute on function public.get_sprint_runs(text) to authenticated, service_role;
