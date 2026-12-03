-- =====================================================================
-- Moderated profile media: animated (GIF) and photo pictures, custom banners
--
-- Nothing a player uploads is public until it has been checked.
--
--   1. The browser uploads to the private "media-pending" bucket, under '<uid>/'.
--      Photos are cropped and re-encoded first; GIFs go up as they are, so they stay animated.
--   2. submit_media(kind, path, mime) opens a review and returns its id.
--   3. The moderate-media Edge Function (service_role) checks sampled frames, then calls
--      media_review_finish. Approved: the file is copied to the public "avatars" or "banners"
--      bucket and the profile points at it. Rejected: the file is deleted.
--      If the check can't run (no key, provider down), the review stays pending for a person.
--
-- Players can no longer write to "avatars" themselves, and set_avatar only clears.
-- Three rejections in 24 hours block new uploads for 24 hours (media_blocked).
--
--   profiles.banner_path   Path in "banners" ('<uid>/…'), or null for the rank banner.
--   private.media_reviews  One row per upload. Server code only; players see their own
--                          state through my_player() (avatar_review, banner_review).
--
--   submit_media(kind, path, mime)        signed in      Opens a review for a file in media-pending/<you>/.
--   clear_profile_media(kind)             signed in      Back to the initial / the rank banner. Drops pending uploads of that kind.
--   media_review_load(id)                 server only    The review, for the Edge Function.
--   media_review_finish(id, status, …)    server only    Approve (with the public path) or reject.
--   media_reviews_pending(limit)          server only    The queue a person works through.
-- =====================================================================


-- ---------------------------------------------------------------------
-- Columns and the review table
-- ---------------------------------------------------------------------

alter table public.profiles add column banner_path text;

create table private.media_reviews (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  kind         text not null check (kind in ('avatar', 'banner')),
  pending_path text not null,
  mime         text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'superseded')),
  public_path  text,
  reason       text,
  scores       jsonb,
  decided_by   text check (decided_by in ('auto', 'staff')),
  -- True once the file in media-pending is gone (or handed to the Edge Function to delete).
  file_removed boolean not null default false,
  created_at   timestamptz not null default now(),
  decided_at   timestamptz
);
create index media_reviews_user on private.media_reviews (user_id, kind, created_at desc);
create index media_reviews_queue on private.media_reviews (created_at) where status = 'pending';
alter table private.media_reviews enable row level security;


-- ---------------------------------------------------------------------
-- Buckets and storage policies
-- ---------------------------------------------------------------------

-- Pictures: GIFs allowed, 4 MB (a still is re-encoded to a small WebP; a GIF is stored as uploaded).
update storage.buckets
   set file_size_limit = 4194304,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'avatars';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('banners', 'banners', true, 8388608, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
       ('media-pending', 'media-pending', false, 8388608, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Only the Edge Function puts files in the public buckets now.
drop policy "avatars: upload to own folder" on storage.objects;
drop policy "avatars: replace in own folder" on storage.objects;

-- Banners: like avatars, you can list and delete your own (the folder sweep after a removal).
create policy "banners: read own folder" on storage.objects for select to authenticated
  using (bucket_id = 'banners' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "banners: delete from own folder" on storage.objects for delete to authenticated
  using (bucket_id = 'banners' and (storage.foldername(name))[1] = auth.uid()::text);

-- Pending: upload into your own folder only. No reading, replacing or deleting: the Edge Function does that.
create policy "media-pending: upload to own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'media-pending' and (storage.foldername(name))[1] = auth.uid()::text);


-- ---------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------

-- Open a review for a file you've uploaded to media-pending/<you>/<kind>-<anything>.<ext>.
-- A newer upload of the same kind replaces a pending one (the older one is never published).
create or replace function public.submit_media(p_kind text, p_path text, p_mime text)
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_id uuid;
begin
  if not exists (select 1 from profiles where id = uid) then raise exception 'no_profile'; end if;
  if p_kind is null or p_kind not in ('avatar', 'banner') then raise exception 'media_invalid_kind'; end if;
  if p_mime is null or p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif') then
    raise exception 'media_wrong_type';
  end if;
  if p_path is null or p_path !~ ('^' || uid::text || '/' || p_kind || '-[A-Za-z0-9_-]+\.(webp|png|jpg|gif)$') then
    raise exception 'media_path_invalid';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'media-pending' and name = p_path) then
    raise exception 'media_missing';
  end if;
  if (select count(*) from media_reviews
       where user_id = uid and status = 'rejected' and decided_at > now() - interval '24 hours') >= 3 then
    raise exception 'media_blocked';
  end if;
  perform private.rate_limit('media_upload', uid::text, 20, interval '1 hour');

  update media_reviews set status = 'superseded', decided_at = now()
   where user_id = uid and kind = p_kind and status = 'pending';

  insert into media_reviews (user_id, kind, pending_path, mime) values (uid, p_kind, p_path, p_mime)
  returning id into v_id;
  return v_id;
end
$$;

-- Back to the initial-letter picture or the rank banner. Pending uploads of that kind are dropped,
-- so a review that finishes later can't put the old file back.
create or replace function public.clear_profile_media(p_kind text)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare uid uuid := private.require_uid();
begin
  if not exists (select 1 from profiles where id = uid) then raise exception 'no_profile'; end if;
  if p_kind is null or p_kind not in ('avatar', 'banner') then raise exception 'media_invalid_kind'; end if;
  update media_reviews set status = 'superseded', decided_at = now()
   where user_id = uid and kind = p_kind and status = 'pending';
  if p_kind = 'avatar' then
    update profiles set avatar_path = null where id = uid;
  else
    update profiles set banner_path = null where id = uid;
  end if;
end
$$;

-- Kept for the old client: clearing still works, pointing at a file doesn't (every picture is reviewed now).
create or replace function public.set_avatar(p_path text)
returns text language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  if p_path is not null then raise exception 'media_needs_review'; end if;
  perform public.clear_profile_media('avatar');
  return null;
end
$$;


-- ---------------------------------------------------------------------
-- Server-only functions (moderate-media Edge Function, service_role)
-- ---------------------------------------------------------------------

create or replace function public.media_review_load(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, private, pg_temp as $$
  select jsonb_build_object('id', r.id, 'user_id', r.user_id, 'kind', r.kind, 'pending_path', r.pending_path,
                            'mime', r.mime, 'status', r.status)
    from private.media_reviews r where r.id = p_id;
$$;

-- Decide a pending review. Approved needs the path the file was copied to in the public bucket
-- ('<owner>/…'); the profile then points at it. Returns the owner, the kind, and the pending files
-- the caller should now delete from media-pending: this one, plus any of the owner's superseded uploads.
create or replace function public.media_review_finish(
  p_id uuid, p_status text, p_public_path text, p_reason text, p_scores jsonb, p_by text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  r private.media_reviews;
  v_stale text[];
begin
  if p_status is null or p_status not in ('approved', 'rejected') then raise exception 'invalid_status'; end if;
  if p_by is null or p_by not in ('auto', 'staff') then raise exception 'invalid_decider'; end if;

  select * into r from media_reviews where id = p_id for update;
  if not found then raise exception 'review_not_found'; end if;
  if r.status <> 'pending' then raise exception 'review_not_pending'; end if;

  if p_status = 'approved' then
    if p_public_path is null or p_public_path !~ ('^' || r.user_id::text || '/' || r.kind || '-[A-Za-z0-9_-]+\.(webp|png|jpg|gif)$') then
      raise exception 'media_path_invalid';
    end if;
    if r.kind = 'avatar' then
      update profiles set avatar_path = p_public_path where id = r.user_id;
    else
      update profiles set banner_path = p_public_path where id = r.user_id;
    end if;
  end if;

  update media_reviews
     set status = p_status, public_path = case when p_status = 'approved' then p_public_path end,
         reason = p_reason, scores = p_scores, decided_by = p_by, decided_at = now(), file_removed = true
   where id = p_id;

  with stale as (
    update media_reviews set file_removed = true
     where user_id = r.user_id and status = 'superseded' and not file_removed
    returning pending_path
  )
  select coalesce(array_agg(pending_path), '{}') into v_stale from stale;

  return jsonb_build_object('user_id', r.user_id, 'kind', r.kind,
                            'remove', to_jsonb(array_prepend(r.pending_path, v_stale)));
end
$$;

-- Oldest first: what's waiting for a person.
create or replace function public.media_reviews_pending(p_limit int default 50)
returns jsonb language sql stable security definer set search_path = public, private, pg_temp as $$
  select coalesce(jsonb_agg(x order by x ->> 'created_at'), '[]')
    from (select jsonb_build_object('id', r.id, 'username', p.username, 'kind', r.kind, 'mime', r.mime,
                                    'pending_path', r.pending_path, 'reason', r.reason, 'created_at', r.created_at) x
            from private.media_reviews r join public.profiles p on p.id = r.user_id
           where r.status = 'pending'
           order by r.created_at
           limit greatest(1, least(coalesce(p_limit, 50), 200))) q;
$$;


-- ---------------------------------------------------------------------
-- What players read: my_player and the duel cards gain the banner
-- ---------------------------------------------------------------------

-- The latest review of a kind, as the owner sees it: 'pending', 'rejected' (in the last day), or null.
create or replace function private.my_review_state(p_user uuid, p_kind text)
returns text language sql stable security definer set search_path = public, private, pg_temp as $$
  select case
           when r.status = 'pending' then 'pending'
           when r.status = 'rejected' and r.decided_at > now() - interval '24 hours' then 'rejected'
         end
    from private.media_reviews r
   where r.user_id = p_user and r.kind = p_kind and r.status <> 'superseded'
   order by r.created_at desc
   limit 1;
$$;

drop function public.my_player();
create function public.my_player()
returns table (id uuid, username text, elo int, matches_played int, wins int, losses int, draws int, needs_rename boolean,
               banner text, accent int, tagline text, avatar_path text, banner_path text,
               avatar_review text, banner_review text)
language sql stable security definer set search_path = public, private, pg_temp as $$
  select p.id, p.username, p.elo, p.matches_played, p.wins, p.losses, p.draws,
         exists (select 1 from private.username_flags f where f.user_id = p.id),
         p.banner, p.accent, p.tagline, p.avatar_path, p.banner_path,
         private.my_review_state(p.id, 'avatar'), private.my_review_state(p.id, 'banner')
    from public.profiles p
   where p.id = auth.uid();
$$;

create or replace function private.player_card(p_user uuid)
returns jsonb language sql stable security definer set search_path = public, private, pg_temp as $$
  select jsonb_build_object(
    'banner', p.banner, 'accent', p.accent, 'avatar_path', p.avatar_path, 'banner_path', p.banner_path,
    'wins', p.wins, 'losses', p.losses, 'draws', p.draws)
    from profiles p where p.id = p_user;
$$;


-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------

revoke all on table private.media_reviews from public, anon, authenticated;
revoke all on function
  public.submit_media(text, text, text),
  public.clear_profile_media(text),
  public.set_avatar(text),
  public.media_review_load(uuid),
  public.media_review_finish(uuid, text, text, text, jsonb, text),
  public.media_reviews_pending(int),
  private.my_review_state(uuid, text),
  private.player_card(uuid),
  public.my_player()
from public, anon, authenticated;

grant execute on function
  public.submit_media(text, text, text),
  public.clear_profile_media(text),
  public.set_avatar(text),
  public.my_player()
to authenticated;
grant execute on function
  public.media_review_load(uuid),
  public.media_review_finish(uuid, text, text, text, jsonb, text),
  public.media_reviews_pending(int)
to service_role;
grant execute on all functions in schema public to service_role;
grant all on all functions in schema private to service_role;
grant all on private.media_reviews to service_role;
