-- Use the existing project-scoped notify endpoint and bearer. A new environment
-- without its own Vault configuration leaves notifications queued.
create or replace function private.run_organizer_worker(p_job text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text;
begin
  if p_job = 'submission-notify' then
    if not exists(select 1 from private.submission_notify_outbox where
       (status = 'queued' and next_attempt_at <= now()) or (status = 'attempting' and lease_until < now()) or
       (status = 'ambiguous' and next_attempt_at <= now() and first_attempt_at > now() - interval '23 hours')) then return null; end if;
  elsif p_job = 'submission-storage-clean' then
    if not exists(select 1 from private.submission_storage_jobs where status in ('queued','attempting') and next_attempt_at <= now()) then return null; end if;
  else return null;
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'notify_function_url';
  if v_url is null or not private.notify_url_ok(v_url) or v_url !~ '/functions/v1/weekly-email$' then return null; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'notify_cron_secret';
  if nullif(v_key, '') is null then return null; end if;
  return net.http_post(url := replace(v_url, '/functions/v1/weekly-email', '/functions/v1/' || p_job),
    headers := jsonb_build_object('Authorization','Bearer ' || v_key,'Content-Type','application/json'),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
end $$;
revoke all on function private.run_organizer_worker(text) from public, anon, authenticated, service_role;
select cron.schedule('tv-organizer-mail','* * * * *', $$select private.run_organizer_worker('submission-notify')$$);
select cron.schedule('tv-organizer-storage','*/5 * * * *', $$select private.run_organizer_worker('submission-storage-clean')$$);
