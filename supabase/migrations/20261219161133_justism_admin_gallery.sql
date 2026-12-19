-- Keep the existing lookup HMAC and encrypt the student number separately
-- for the authenticated gallery. Earlier photos remain readable.
alter table public.justism_photos add column student_id_ciphertext text
  check (student_id_ciphertext ~ '^[0-9a-f]{24}\.[0-9a-f]+$'
    and char_length(student_id_ciphertext) between 59 and 8249
    and char_length(student_id_ciphertext) % 2 = 1);

create index justism_photos_admin_gallery
  on public.justism_photos (created_at desc, id desc) where state = 'ready';

-- The optional argument keeps the previous deployed capture function working
-- during rollout. Retrying an earlier reservation can fill its missing ID.
drop function public.justism_reserve_student_photo(uuid, text, text, text, timestamptz);
create function public.justism_reserve_student_photo(
  p_request_id uuid, p_fingerprint text, p_frame text, p_student_lookup_key text,
  p_expires_at timestamptz, p_student_id_ciphertext text default null
) returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  if p_expires_at <= now() then return; end if;
  insert into public.justism_photos (request_id, fingerprint, frame, student_lookup_key, expires_at, student_id_ciphertext)
  values (p_request_id, p_fingerprint, p_frame, p_student_lookup_key, p_expires_at, p_student_id_ciphertext)
  on conflict (request_id) do nothing;

  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.fingerprint <> p_fingerprint or photo.student_lookup_key <> p_student_lookup_key
    or photo.state = 'deleting' or photo.expires_at <= now() then return; end if;
  if photo.state = 'pending' or (photo.student_id_ciphertext is null and p_student_id_ciphertext is not null) then
    update public.justism_photos set
      student_id_ciphertext = coalesce(photo.student_id_ciphertext, p_student_id_ciphertext),
      touched_at = case when photo.state = 'pending' then now() else photo.touched_at end
    where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

create table public.justism_admin_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);
create index justism_admin_sessions_expiry on public.justism_admin_sessions (expires_at);
alter table public.justism_admin_sessions enable row level security;
revoke all on public.justism_admin_sessions from public, anon, authenticated;
grant select, insert, delete on public.justism_admin_sessions to service_role;

-- Reserve each login attempt before checking the PIN. Limit failed guesses
-- across both the connecting network and the single shared admin account.
create function public.justism_consume_admin_login(p_client_key text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  client_hits integer;
  global_hits integer;
begin
  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values ('admin-login:' || p_client_key, date_trunc('hour', now()), 1)
  on conflict (client_key, window_start) do update set hits = limits.hits + 1
    where limits.hits < 5 returning hits into client_hits;
  if client_hits is null then return false; end if;

  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values ('admin-login:global', date_trunc('day', now()), 1)
  on conflict (client_key, window_start) do update set hits = limits.hits + 1
    where limits.hits < 12 returning hits into global_hits;
  return global_hits is not null;
end;
$$;

-- Only the Edge Function can open a session after verifying the password.
-- Refund the successful attempt so ordinary re-logins do not exhaust quotas.
create function public.justism_open_admin_session(
  p_client_key text, p_token_hash text, p_expires_at timestamptz
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.justism_admin_sessions(token_hash, expires_at)
  values (p_token_hash, p_expires_at);

  update public.justism_lookup_limits set hits = hits - 1
    where client_key = 'admin-login:' || p_client_key and window_start = date_trunc('hour', now()) and hits > 1;
  if not found then
    delete from public.justism_lookup_limits
      where client_key = 'admin-login:' || p_client_key and window_start = date_trunc('hour', now()) and hits = 1;
  end if;
  update public.justism_lookup_limits set hits = hits - 1
    where client_key = 'admin-login:global' and window_start = date_trunc('day', now()) and hits > 1;
  if not found then
    delete from public.justism_lookup_limits
      where client_key = 'admin-login:global' and window_start = date_trunc('day', now()) and hits = 1;
  end if;
end;
$$;

create function public.justism_admin_list_photos(
  p_frame text, p_before_created_at timestamptz, p_before_id uuid, p_limit integer
) returns setof public.justism_photos
language sql stable security invoker set search_path = '' as $$
  select p.* from public.justism_photos p
  where p.state = 'ready' and p.expires_at > now()
    and (p_frame is null or p.frame = p_frame)
    and (p_before_created_at is null or (p.created_at, p.id) < (p_before_created_at, p_before_id))
  order by p.created_at desc, p.id desc
  limit greatest(1, least(p_limit, 25));
$$;

create function public.justism_admin_photo_counts()
returns table (standard bigint, startup bigint)
language sql stable security invoker set search_path = '' as $$
  select count(*) filter (where p.frame = 'standard'), count(*) filter (where p.frame = 'startup')
  from public.justism_photos p where p.state = 'ready' and p.expires_at > now();
$$;

-- Keep the existing scheduled photo deletion and also expire admin sessions
-- and old login counters.
create or replace function public.justism_claim_cleanup() returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.justism_lookup_limits
  where (client_key <> 'admin-login:global' and window_start < now() - interval '1 hour')
     or (client_key = 'admin-login:global' and window_start < now() - interval '2 days');
  delete from public.justism_admin_sessions where expires_at <= now();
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

revoke all on function public.justism_reserve_student_photo(uuid, text, text, text, timestamptz, text),
  public.justism_consume_admin_login(text), public.justism_open_admin_session(text, text, timestamptz),
  public.justism_admin_list_photos(text, timestamptz, uuid, integer), public.justism_admin_photo_counts()
  from public, anon, authenticated;
grant execute on function public.justism_reserve_student_photo(uuid, text, text, text, timestamptz, text),
  public.justism_consume_admin_login(text), public.justism_open_admin_session(text, text, timestamptz),
  public.justism_admin_list_photos(text, timestamptz, uuid, integer), public.justism_admin_photo_counts()
  to service_role;
