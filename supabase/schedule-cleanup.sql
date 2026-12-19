-- Run after creating the Vault secrets justism_url (project API URL) and
-- justism_cleanup_secret (same value as JUSTISM_CLEANUP_SECRET in the function).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'justism_url')
    or not exists (select 1 from vault.decrypted_secrets where name = 'justism_cleanup_secret') then
    raise exception 'Configure the two Justism Vault secrets first';
  end if;
end;
$$;

select cron.schedule('justism-cleanup', '*/10 * * * *', $$
  select net.http_post(
    url := (select rtrim(decrypted_secret, '/') from vault.decrypted_secrets where name = 'justism_url') || '/functions/v1/justism/cleanup',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-justism-cleanup',
      (select decrypted_secret from vault.decrypted_secrets where name = 'justism_cleanup_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
