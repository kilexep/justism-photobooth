create table public.justism_photos (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  owner_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  frame text not null check (frame in ('standard', 'startup')),
  object_key text generated always as (id::text || '/photo.jpg') stored unique,
  preview_key text generated always as (id::text || '/preview.jpg') stored unique,
  state text not null default 'pending' check (state in ('pending', 'ready', 'deleting')),
  created_at timestamptz not null default now(),
  touched_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table public.justism_recipients (
  photo_id uuid not null references public.justism_photos(id) on delete cascade,
  lookup_key text not null check (lookup_key ~ '^[0-9a-f]{64}$'),
  primary key (photo_id, lookup_key)
);

create index justism_recipients_lookup on public.justism_recipients (lookup_key);
create index justism_photos_cleanup on public.justism_photos (state, expires_at, touched_at);

create table public.justism_lookup_limits (
  client_key text not null,
  window_start timestamptz not null,
  hits integer not null check (hits > 0),
  primary key (client_key, window_start)
);

alter table public.justism_photos enable row level security;
alter table public.justism_recipients enable row level security;
alter table public.justism_lookup_limits enable row level security;
revoke all on public.justism_photos, public.justism_recipients, public.justism_lookup_limits from public, anon, authenticated;
grant select, insert, update, delete on public.justism_photos, public.justism_recipients, public.justism_lookup_limits to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('justism-photos', 'justism-photos', false, 41943040, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 41943040, allowed_mime_types = array['image/jpeg'];

-- These restrictive policies also block browser access if another permissive
-- Storage policy exists in the project. Only the service-side API reads files.
create policy justism_private_objects on storage.objects as restrictive
for all to anon, authenticated using (bucket_id <> 'justism-photos') with check (bucket_id <> 'justism-photos');
create policy justism_private_bucket on storage.buckets as restrictive
for all to anon, authenticated using (id <> 'justism-photos') with check (id <> 'justism-photos');

create function public.justism_reserve_photo(
  p_request_id uuid, p_owner_id uuid, p_fingerprint text, p_frame text, p_expires_at timestamptz
) returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  if p_expires_at <= now() then return; end if;
  insert into public.justism_photos (request_id, owner_id, fingerprint, frame, expires_at)
  values (p_request_id, p_owner_id, p_fingerprint, p_frame, p_expires_at)
  on conflict (request_id) do nothing;

  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.owner_id <> p_owner_id or photo.fingerprint <> p_fingerprint
    or photo.state = 'deleting' or photo.expires_at <= now() then return; end if;

  if photo.state = 'pending' then
    update public.justism_photos set touched_at = now() where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

create function public.justism_commit_photo(p_request_id uuid, p_fingerprint text, p_lookup_key text)
returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.fingerprint <> p_fingerprint or photo.state = 'deleting'
    or photo.expires_at <= now() then return; end if;

  if photo.state = 'pending' then
    insert into public.justism_recipients (photo_id, lookup_key) values (photo.id, p_lookup_key)
    on conflict do nothing;
    update public.justism_photos set state = 'ready', touched_at = now() where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

create function public.justism_lookup(p_lookup_key text) returns setof public.justism_photos
language sql stable security invoker set search_path = '' as $$
  select p.* from public.justism_photos p
  join public.justism_recipients r on r.photo_id = p.id
  where r.lookup_key = p_lookup_key and p.state = 'ready' and p.expires_at > now()
  order by p.created_at desc, p.id;
$$;

-- Keep a shared per-network and site-wide budget in PostgreSQL. Both increments
-- are atomic, so different Edge Function instances use the same limits.
create function public.justism_consume_lookup(p_client_key text) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  window_time timestamptz := date_trunc('minute', now());
  global_hits integer;
  client_hits integer;
begin
  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values (p_client_key, window_time, 1) on conflict (client_key, window_start)
  do update set hits = limits.hits + 1 where limits.hits < 40 returning hits into client_hits;
  if client_hits is null then return false; end if;

  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values ('global', window_time, 1) on conflict (client_key, window_start)
  do update set hits = limits.hits + 1 where limits.hits < 600 returning hits into global_hits;
  return global_hits is not null;
end;
$$;

create function public.justism_claim_cleanup() returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.justism_lookup_limits where window_start < now() - interval '1 hour';
  return query
  with candidates as (
    select id from public.justism_photos
    where (state = 'ready' and expires_at <= now() and touched_at < now() - interval '15 minutes')
      or (state = 'pending' and touched_at < now() - interval '30 minutes')
      or (state = 'deleting' and touched_at < now() - interval '5 minutes')
    order by touched_at limit 100 for update skip locked
  )
  update public.justism_photos p set state = 'deleting', touched_at = now()
  from candidates c where p.id = c.id returning p.*;
end;
$$;

revoke all on function public.justism_reserve_photo(uuid, uuid, text, text, timestamptz),
  public.justism_commit_photo(uuid, text, text), public.justism_lookup(text),
  public.justism_consume_lookup(text), public.justism_claim_cleanup() from public, anon, authenticated;
grant execute on function public.justism_reserve_photo(uuid, uuid, text, text, timestamptz),
  public.justism_commit_photo(uuid, text, text), public.justism_lookup(text),
  public.justism_consume_lookup(text), public.justism_claim_cleanup() to service_role;
