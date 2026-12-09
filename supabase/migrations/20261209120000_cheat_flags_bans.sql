-- =====================================================================
-- Cheat flags and bans
--
--   cheat_flags   One row per cheat signal: a paste, or a forfeit from switching tabs.
--   bans          One row per ban. ends_at null means permanent.
--
-- Escalation, on all-time flags: the 3rd flag gives a 3-day ban, the 6th a 7-day ban and the 9th a
-- permanent ban. No other count bans.
--
--   private.add_cheat_flag(user, match, slot, kind)   server only   Records a flag, bans if due.
--   private.active_ban(user)                          server only   The ban in force now, or null.
--   my_ban()                                          signed in     Your own ban in force now, or null.
--
-- Row level security (RLS), in plain English:
--
--   * A signed-in player can read their own flags and bans, and nobody else's.
--   * Signed-out visitors can read nothing.
--   * The browser can't write: it is only granted select, and there are no insert, update or
--     delete policies. Otherwise a player could delete their own flags or lift their own ban.
--   * Server code writes with service_role (or the private functions), which bypass RLS.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table public.cheat_flags (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  match_id   uuid references public.matches(id) on delete set null,
  slot       text check (slot in ('A', 'B', 'C')),
  kind       text not null check (kind in ('paste', 'tab_forfeit')),
  created_at timestamptz not null default now()
);

create table public.bans (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  starts_at  timestamptz not null default now(),
  ends_at    timestamptz,                -- null = permanent
  flag_count int not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index on public.cheat_flags (user_id);
create index on public.bans (user_id);

alter table public.cheat_flags enable row level security;
alter table public.bans        enable row level security;

-- ---------------------------------------------------------------------
-- Policies. Read only: server code writes.
-- ---------------------------------------------------------------------

create policy "cheat flags: read own" on public.cheat_flags for select to authenticated
  using (user_id = auth.uid());

create policy "bans: read own" on public.bans for select to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- Grants. New tables are open by default, so close them first.
-- ---------------------------------------------------------------------

revoke all on public.cheat_flags, public.bans from public, anon, authenticated;
grant all on public.cheat_flags, public.bans to service_role;
grant select on public.cheat_flags, public.bans to authenticated;

-- ---------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------

-- Records a flag and returns the user's all-time flag count. Bans at 3, 6 and 9.
create function private.add_cheat_flag(p_user uuid, p_match uuid, p_slot text, p_kind text)
returns int language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_count int;
  v_now timestamptz := now();
begin
  -- One flag at a time per user, so two flags at once can't both miss (or both hit) a threshold.
  perform 1 from profiles where id = p_user for update;

  insert into cheat_flags (user_id, match_id, slot, kind) values (p_user, p_match, p_slot, p_kind);

  select count(*) into v_count from cheat_flags where user_id = p_user;

  if v_count = 3 then
    insert into bans (user_id, starts_at, ends_at, flag_count) values (p_user, v_now, v_now + interval '3 days', v_count);
  elsif v_count = 6 then
    insert into bans (user_id, starts_at, ends_at, flag_count) values (p_user, v_now, v_now + interval '7 days', v_count);
  elsif v_count = 9 then
    insert into bans (user_id, starts_at, ends_at, flag_count) values (p_user, v_now, null, v_count);
  end if;

  return v_count;
end
$$;

-- The ban in force now: not revoked, started, not ended. Permanent first, then the latest-ending.
create function private.active_ban(p_user uuid)
returns public.bans language sql stable set search_path = public, private, pg_temp as $$
  select *
    from bans
   where user_id = p_user
     and revoked_at is null
     and starts_at <= now()
     and (ends_at is null or ends_at > now())
   order by ends_at desc nulls first, id desc
   limit 1
$$;

revoke all on function private.add_cheat_flag(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function private.active_ban(uuid) from public, anon, authenticated;

-- Your own ban in force now, or null.
create function public.my_ban()
returns jsonb language plpgsql stable security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  b bans;
begin
  b := private.active_ban(uid);
  if b.id is null then
    return null;
  end if;
  return jsonb_build_object('startsAt', b.starts_at, 'endsAt', b.ends_at, 'flagCount', b.flag_count);
end
$$;

revoke all on function public.my_ban() from public, anon, authenticated;
grant execute on function public.my_ban() to authenticated, service_role;
