-- Keep the original reservation signature available while the new Edge
-- Function is deploying. Existing photo and recipient rows stay in place.
alter table public.justism_photos alter column owner_id drop not null;

create function public.justism_reserve_photo(
  p_request_id uuid, p_fingerprint text, p_frame text, p_expires_at timestamptz
) returns setof public.justism_photos
language plpgsql security invoker set search_path = '' as $$
declare
  photo public.justism_photos;
begin
  if p_expires_at <= now() then return; end if;
  insert into public.justism_photos (request_id, fingerprint, frame, expires_at)
  values (p_request_id, p_fingerprint, p_frame, p_expires_at)
  on conflict (request_id) do nothing;

  select * into photo from public.justism_photos where request_id = p_request_id for update;
  if not found or photo.fingerprint <> p_fingerprint or photo.state = 'deleting'
    or photo.expires_at <= now() then return; end if;

  if photo.state = 'pending' then
    update public.justism_photos set touched_at = now() where id = photo.id returning * into photo;
  end if;
  return next photo;
end;
$$;

-- Uploads are available without an account. Keep their per-network and
-- site-wide budgets separate from the student lookup budget.
create function public.justism_consume_upload(p_client_key text) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  window_time timestamptz := date_trunc('minute', now());
  global_hits integer;
  client_hits integer;
begin
  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values ('upload:' || p_client_key, window_time, 1) on conflict (client_key, window_start)
  do update set hits = limits.hits + 1 where limits.hits < 15 returning hits into client_hits;
  if client_hits is null then return false; end if;

  insert into public.justism_lookup_limits as limits (client_key, window_start, hits)
  values ('upload:global', window_time, 1) on conflict (client_key, window_start)
  do update set hits = limits.hits + 1 where limits.hits < 120 returning hits into global_hits;
  return global_hits is not null;
end;
$$;

revoke all on function public.justism_reserve_photo(uuid, text, text, timestamptz),
  public.justism_consume_upload(text) from public, anon, authenticated;
grant execute on function public.justism_reserve_photo(uuid, text, text, timestamptz),
  public.justism_consume_upload(text) to service_role;
