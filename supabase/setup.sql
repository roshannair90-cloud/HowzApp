-- =====================================================================
--  HowzApp database setup
--  Paste this whole file into Supabase -> SQL Editor -> Run.
--  It is safe to run again later (e.g. after an app update): it never
--  deletes your chat, it only (re)creates HowzApp's tables/rules.
-- =====================================================================

-- ---------- Tables ---------------------------------------------------

-- One single row: the shared-key fingerprint + app-wide state.
create table if not exists public.hz_config (
  id                 int primary key default 1 check (id = 1),
  salt               text not null,          -- random, public, used to derive keys
  verifier_hash      text not null,          -- sha256 of the key's "auth fingerprint"
  key_check          text not null,          -- a known text encrypted with the chat key
  failed_attempts    int  not null default 0,
  locked_until       timestamptz,
  reset_requested_by uuid,
  reset_requested_at timestamptz,
  chat_epoch         int  not null default 0, -- bumps every time the chat is reset
  created_at         timestamptz not null default now()
);

-- The (max) two people.
create table if not exists public.hz_profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null unique,
  last_seen    timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

-- Messages. "body" is always encrypted on the phone before it gets here.
create table if not exists public.hz_messages (
  id         uuid primary key default gen_random_uuid(),
  sender     uuid not null references public.hz_profiles (id) on delete cascade,
  kind       text not null check (kind in ('text','image','gif','video','audio')),
  body       text not null,
  media_path text,
  reply_to   uuid references public.hz_messages (id) on delete set null,
  reactions  jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists hz_messages_created_idx on public.hz_messages (created_at desc);

-- Server decides the time + reactions start empty.
create or replace function public._hz_msg_defaults() returns trigger
language plpgsql as $$
begin
  new.created_at := now();
  new.reactions  := '{}'::jsonb;
  return new;
end $$;
drop trigger if exists hz_msg_defaults on public.hz_messages;
create trigger hz_msg_defaults before insert on public.hz_messages
  for each row execute function public._hz_msg_defaults();

-- ---------- Helpers (internal, not callable from the app) --------------

create or replace function public.hz_is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.hz_profiles where id = auth.uid());
$$;

create or replace function public._hz_email(p_username text) returns text
language sql immutable as $$ select lower(p_username) || '@howzapp.local' $$;

-- Checks the shared key fingerprint. Locks for 15 min after 5 wrong tries.
create or replace function public._hz_check_key(p_verifier text) returns text
language plpgsql security definer set search_path = public as $$
declare c public.hz_config;
begin
  select * into c from public.hz_config where id = 1 for update;
  if not found then return 'not_setup'; end if;
  if c.locked_until is not null and c.locked_until > now() then return 'locked'; end if;
  if encode(sha256(convert_to(coalesce(p_verifier, ''), 'UTF8')), 'hex') = c.verifier_hash then
    update public.hz_config set failed_attempts = 0, locked_until = null where id = 1;
    return 'ok';
  end if;
  if c.failed_attempts + 1 >= 5 then
    update public.hz_config set failed_attempts = 0, locked_until = now() + interval '15 minutes' where id = 1;
    return 'locked';
  end if;
  update public.hz_config set failed_attempts = c.failed_attempts + 1 where id = 1;
  return 'wrong_key';
end $$;

-- Creates a login (Supabase Auth user) + profile without public sign-ups.
create or replace function public._hz_create_user(p_username text, p_password text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := gen_random_uuid(); em text := public._hz_email(p_username);
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
  ) values (
    '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
    extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('username', lower(p_username)), now(), now(),
    '', '', '', '', '', '', '', ''
  );
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (uid::text, uid, jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true),
          'email', now(), now(), now());
  insert into public.hz_profiles (id, username) values (uid, lower(p_username));
  return uid;
end $$;

create or replace function public._hz_validate(p_username text, p_password text) returns text
language plpgsql immutable as $$
begin
  if p_username is null or lower(p_username) !~ '^[a-z0-9_]{3,20}$' then return 'bad_username'; end if;
  if p_password is null or length(p_password) < 6 then return 'short_password'; end if;
  return 'ok';
end $$;

-- ---------- App functions (called from the app) ------------------------

-- Before login: how many people have joined (0, 1 or 2) + the public salt.
create or replace function public.hz_status() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'users', (select count(*) from public.hz_profiles),
    'salt',  (select salt from public.hz_config where id = 1));
$$;

-- Person 1: creates the shared key + their account.
create or replace function public.hz_setup(p_username text, p_password text, p_salt text,
                                           p_verifier text, p_key_check text) returns json
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  perform pg_advisory_xact_lock(424242);
  if exists (select 1 from public.hz_config) or exists (select 1 from public.hz_profiles) then
    return json_build_object('ok', false, 'error', 'already_setup');
  end if;
  v := public._hz_validate(p_username, p_password);
  if v <> 'ok' then return json_build_object('ok', false, 'error', v); end if;
  if coalesce(p_salt, '') = '' or coalesce(p_key_check, '') = '' or coalesce(p_verifier, '') !~ '^[0-9a-f]{64}$' then
    return json_build_object('ok', false, 'error', 'bad_request');
  end if;
  delete from auth.users where email = public._hz_email(p_username);  -- leftovers from an old setup
  insert into public.hz_config (salt, verifier_hash, key_check)
  values (p_salt, encode(sha256(convert_to(p_verifier, 'UTF8')), 'hex'), p_key_check);
  perform public._hz_create_user(p_username, p_password);
  return json_build_object('ok', true);
end $$;

-- Person 2: joins with the shared key. After this, sign-up is locked.
create or replace function public.hz_join(p_username text, p_password text, p_verifier text) returns json
language plpgsql security definer set search_path = public as $$
declare v text; k text;
begin
  perform pg_advisory_xact_lock(424242);
  if not exists (select 1 from public.hz_config) then return json_build_object('ok', false, 'error', 'not_setup'); end if;
  if (select count(*) from public.hz_profiles) >= 2 then return json_build_object('ok', false, 'error', 'full'); end if;
  v := public._hz_validate(p_username, p_password);
  if v <> 'ok' then return json_build_object('ok', false, 'error', v); end if;
  k := public._hz_check_key(p_verifier);
  if k <> 'ok' then return json_build_object('ok', false, 'error', k); end if;
  if exists (select 1 from public.hz_profiles where username = lower(p_username)) then
    return json_build_object('ok', false, 'error', 'username_taken');
  end if;
  delete from auth.users where email = public._hz_email(p_username);
  perform public._hz_create_user(p_username, p_password);
  return json_build_object('ok', true);
end $$;

-- Forgot password: the shared key lets you set a new one.
create or replace function public.hz_reset_password(p_username text, p_password text, p_verifier text) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare k text; uid uuid;
begin
  if coalesce(length(p_password), 0) < 6 then return json_build_object('ok', false, 'error', 'short_password'); end if;
  k := public._hz_check_key(p_verifier);
  if k <> 'ok' then return json_build_object('ok', false, 'error', k); end if;
  select id into uid from public.hz_profiles where username = lower(p_username);
  if uid is null then return json_build_object('ok', false, 'error', 'no_user'); end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
                        updated_at = now() where id = uid;
  begin delete from auth.sessions where user_id = uid; exception when others then null; end;
  return json_build_object('ok', true);
end $$;

-- Start over: wipes both accounts, all messages and the key.
create or replace function public.hz_start_over(p_verifier text) returns json
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  k := public._hz_check_key(p_verifier);
  if k <> 'ok' then return json_build_object('ok', false, 'error', k); end if;
  delete from public.hz_messages;
  begin delete from storage.objects where bucket_id = 'hz-media'; exception when others then null; end;
  delete from auth.users where id in (select id from public.hz_profiles);
  delete from public.hz_profiles;
  delete from public.hz_config;
  return json_build_object('ok', true);
end $$;

-- Reset chat (needs both people): one asks, the other confirms.
create or replace function public.hz_request_reset() returns json
language plpgsql security definer set search_path = public as $$
begin
  if not public.hz_is_member() then return json_build_object('ok', false, 'error', 'not_member'); end if;
  update public.hz_config set reset_requested_by = auth.uid(), reset_requested_at = now() where id = 1;
  return json_build_object('ok', true);
end $$;

create or replace function public.hz_cancel_reset() returns json
language plpgsql security definer set search_path = public as $$
begin
  if not public.hz_is_member() then return json_build_object('ok', false, 'error', 'not_member'); end if;
  update public.hz_config set reset_requested_by = null, reset_requested_at = null where id = 1;
  return json_build_object('ok', true);
end $$;

create or replace function public.hz_confirm_reset() returns json
language plpgsql security definer set search_path = public as $$
declare req uuid;
begin
  if not public.hz_is_member() then return json_build_object('ok', false, 'error', 'not_member'); end if;
  select reset_requested_by into req from public.hz_config where id = 1 for update;
  if req is null then return json_build_object('ok', false, 'error', 'no_request'); end if;
  if req = auth.uid() then return json_build_object('ok', false, 'error', 'other_must_confirm'); end if;
  delete from public.hz_messages;
  begin delete from storage.objects where bucket_id = 'hz-media'; exception when others then null; end;
  update public.hz_config set reset_requested_by = null, reset_requested_at = null,
                              chat_epoch = chat_epoch + 1 where id = 1;
  return json_build_object('ok', true);
end $$;

-- Emoji reaction (empty emoji = remove yours).
create or replace function public.hz_react(p_message uuid, p_emoji text) returns json
language plpgsql security definer set search_path = public as $$
begin
  if not public.hz_is_member() then return json_build_object('ok', false, 'error', 'not_member'); end if;
  if coalesce(p_emoji, '') = '' then
    update public.hz_messages set reactions = reactions - auth.uid()::text where id = p_message;
  elsif length(p_emoji) <= 16 then
    update public.hz_messages set reactions = reactions || jsonb_build_object(auth.uid()::text, p_emoji)
    where id = p_message;
  end if;
  return json_build_object('ok', true);
end $$;

-- "I'm online" / "I've read everything".
create or replace function public.hz_touch(p_read boolean) returns void
language sql security definer set search_path = public as $$
  update public.hz_profiles
     set last_seen = now(),
         last_read_at = case when p_read then now() else last_read_at end
   where id = auth.uid();
$$;

-- Storage used by photos/videos (bytes) for the little usage bar.
create or replace function public.hz_storage_used() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare total bigint := 0;
begin
  if not public.hz_is_member() then return 0; end if;
  begin
    select coalesce(sum((metadata->>'size')::bigint), 0) into total
      from storage.objects where bucket_id = 'hz-media';
  exception when others then total := 0;
  end;
  return total;
end $$;

-- ---------- Permissions ---------------------------------------------

revoke all on function public._hz_check_key(text)            from public, anon, authenticated;
revoke all on function public._hz_create_user(text, text)    from public, anon, authenticated;
revoke all on function public._hz_validate(text, text)       from public, anon, authenticated;
revoke all on function public._hz_email(text)                from public, anon, authenticated;
revoke all on function public._hz_msg_defaults()             from public, anon, authenticated;

revoke all on function public.hz_request_reset()  from public, anon;
revoke all on function public.hz_cancel_reset()   from public, anon;
revoke all on function public.hz_confirm_reset()  from public, anon;
revoke all on function public.hz_react(uuid, text) from public, anon;
revoke all on function public.hz_touch(boolean)   from public, anon;
revoke all on function public.hz_storage_used()   from public, anon;

grant execute on function public.hz_status()                                 to anon, authenticated;
grant execute on function public.hz_setup(text, text, text, text, text)       to anon, authenticated;
grant execute on function public.hz_join(text, text, text)                    to anon, authenticated;
grant execute on function public.hz_reset_password(text, text, text)          to anon, authenticated;
grant execute on function public.hz_start_over(text)                          to anon, authenticated;
grant execute on function public.hz_is_member()                               to authenticated;
grant execute on function public.hz_request_reset()                           to authenticated;
grant execute on function public.hz_cancel_reset()                            to authenticated;
grant execute on function public.hz_confirm_reset()                           to authenticated;
grant execute on function public.hz_react(uuid, text)                         to authenticated;
grant execute on function public.hz_touch(boolean)                            to authenticated;
grant execute on function public.hz_storage_used()                            to authenticated;

-- ---------- Row level security: only the two members see anything ---

alter table public.hz_config   enable row level security;
alter table public.hz_profiles enable row level security;
alter table public.hz_messages enable row level security;

revoke all on public.hz_config, public.hz_profiles, public.hz_messages from anon;

drop policy if exists hz_config_read   on public.hz_config;
drop policy if exists hz_profiles_read on public.hz_profiles;
drop policy if exists hz_messages_read on public.hz_messages;
drop policy if exists hz_messages_send on public.hz_messages;

create policy hz_config_read   on public.hz_config   for select to authenticated using (public.hz_is_member());
create policy hz_profiles_read on public.hz_profiles for select to authenticated using (public.hz_is_member());
create policy hz_messages_read on public.hz_messages for select to authenticated using (public.hz_is_member());
create policy hz_messages_send on public.hz_messages for insert to authenticated
  with check (public.hz_is_member() and sender = auth.uid());

-- ---------- Media storage (private bucket, files are encrypted) ------

insert into storage.buckets (id, name, public, file_size_limit)
values ('hz-media', 'hz-media', false, 20971520)   -- 20 MB per file max
on conflict (id) do nothing;

drop policy if exists hz_media_read   on storage.objects;
drop policy if exists hz_media_upload on storage.objects;
drop policy if exists hz_media_delete on storage.objects;

create policy hz_media_read   on storage.objects for select to authenticated
  using (bucket_id = 'hz-media' and public.hz_is_member());
create policy hz_media_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'hz-media' and public.hz_is_member());
create policy hz_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'hz-media' and public.hz_is_member());

-- ---------- Live updates --------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['hz_messages', 'hz_profiles', 'hz_config'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

select 'HowzApp database is ready ✅' as result;
