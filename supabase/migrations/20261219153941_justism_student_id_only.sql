-- The old lookup keys combine the student number and name and cannot be
-- converted back into a student number. Require explicit cleanup before
-- switching schemes; do not silently discard photos from an active booth.
do $$
begin
  if exists (select 1 from public.justism_photos) then
    raise exception 'Legacy Justism photos must be handled before changing the lookup scheme';
  end if;
end;
$$;

alter table public.justism_photos
  add column student_lookup_key text not null check (student_lookup_key ~ '^[0-9a-f]{64}$');

-- The only recipient is now represented by the student's server-side HMAC
-- on the photo itself. Old Edge Functions fail before reserving new uploads.
drop function public.justism_reserve_photo(uuid, text, text, timestamptz);
drop function public.justism_commit_photo(uuid, text, text);
drop function public.justism_lookup(text);
drop table public.justism_recipients;

create index justism_photos_student_lookup
  on public.justism_photos (student_lookup_key, created_at desc, id)
  where state = 'ready';

create function public.justism_reserve_student_photo(
  p_request_id uuid, p_fingerprint text, p_frame text, p_student_lookup_key text, p_expires_at timestamptz
) returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  if p_expires_at <= now() then return; end if;
  insert into public.justism_photos (request_id, fingerprint, frame, student_lookup_key, expires_at)
  values (p_request_id, p_fingerprint, p_frame, p_student_lookup_key, p_expires_at)
  on conflict (request_id) do nothing;

  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.fingerprint <> p_fingerprint or photo.student_lookup_key <> p_student_lookup_key
    or photo.state = 'deleting' or photo.expires_at <= now() then return; end if;

  if photo.state = 'pending' then
    update public.justism_photos set touched_at = now() where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

create function public.justism_commit_student_photo(p_request_id uuid, p_fingerprint text)
returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.fingerprint <> p_fingerprint or photo.state = 'deleting'
    or photo.expires_at <= now() then return; end if;
  if photo.state = 'pending' then
    update public.justism_photos set state = 'ready', touched_at = now() where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

create function public.justism_lookup_student_photos(p_student_lookup_key text)
returns setof public.justism_photos
language sql stable security invoker set search_path = '' as $$
  select p.* from public.justism_photos p
  where p.student_lookup_key = p_student_lookup_key and p.state = 'ready' and p.expires_at > now()
  order by p.created_at desc, p.id;
$$;

revoke all on function public.justism_reserve_student_photo(uuid, text, text, text, timestamptz),
  public.justism_commit_student_photo(uuid, text), public.justism_lookup_student_photos(text)
  from public, anon, authenticated;
grant execute on function public.justism_reserve_student_photo(uuid, text, text, text, timestamptz),
  public.justism_commit_student_photo(uuid, text), public.justism_lookup_student_photos(text)
  to service_role;
