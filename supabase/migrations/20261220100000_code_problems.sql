-- =====================================================================
-- Code problems
--
-- Problems for the 'code' discipline (seeded inactive). Each problem has
-- public and hidden tests as JSONB arrays and moves through a fixed
-- lifecycle: draft -> validated -> approved -> retired, enforced by a
-- trigger. The table is service_role only: no client policy or view, so
-- hidden tests are never readable from clients.
-- =====================================================================

insert into public.disciplines (id, name, active) values ('code', 'Code', false) on conflict (id) do nothing;

create table public.code_problems (
  id uuid primary key default gen_random_uuid(),
  discipline text not null default 'code' references public.disciplines(id) check (discipline = 'code'),
  statement text not null,
  signature text not null,
  -- coalesce: a missing key yields null, which a plain check would let through.
  tests jsonb not null check (coalesce(jsonb_typeof(tests->'public') = 'array' and jsonb_typeof(tests->'hidden') = 'array', false)),
  status text not null default 'draft' check (status in ('draft', 'validated', 'approved', 'retired')),
  created_at timestamptz not null default now()
);

create or replace function private.code_problems_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.status is distinct from 'draft' then
      raise exception 'invalid_status_transition';
    end if;
  elsif new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status = 'validated')
         or (old.status = 'validated' and new.status = 'approved')
         or (old.status = 'approved' and new.status = 'retired')) then
      raise exception 'invalid_status_transition';
    end if;
  end if;
  return new;
end
$$;

revoke execute on function private.code_problems_status() from public, anon, authenticated;

create trigger code_problems_status
  before insert or update of status on public.code_problems
  for each row execute function private.code_problems_status();

alter table public.code_problems enable row level security;

revoke all on public.code_problems from public, anon, authenticated;
grant all on public.code_problems to service_role;
