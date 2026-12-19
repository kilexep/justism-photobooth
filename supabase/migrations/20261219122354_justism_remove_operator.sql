-- The account-free Edge Function uses the four-argument reservation function.
drop function public.justism_reserve_photo(uuid, uuid, text, text, timestamptz);
alter table public.justism_photos drop column owner_id;
