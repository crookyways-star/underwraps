-- Run once in the project's Supabase SQL Editor as postgres.
-- Profile and wishlist item identifiers are UUIDs. Auxiliary tables can use
-- UUID defaults or generated integer keys. Changes succeed or roll back together.
begin;

-- Supply UUID defaults when a pre-existing auxiliary table omitted one.
do $$
declare t regclass;
begin
  foreach t in array array['public.devices'::regclass,'public.access_codes'::regclass,
    'public.app_sessions'::regclass,'public.reservations'::regclass,'public.login_attempts'::regclass] loop
    if exists(select from pg_attribute where attrelid=t and attname='id'
      and atttypid='uuid'::regtype and not atthasdef) then
      execute format('alter table %s alter column id set default gen_random_uuid()',t);
    end if;
  end loop;
end $$;

-- Remember revoked browser credentials without retaining active device records.
create table if not exists public.uw_revoked_devices (
  device_token_hash text primary key
);
alter table public.access_codes add column if not exists allow_rebind boolean not null default false;

create unique index if not exists uw_code_hash on public.access_codes(code_hash);
create unique index if not exists uw_code_profile on public.access_codes(profile_id) where profile_id is not null;
create unique index if not exists uw_device_hash on public.devices(device_token_hash);
create unique index if not exists uw_active_device on public.devices(profile_id);
create unique index if not exists uw_session_hash on public.app_sessions(session_token_hash);
create unique index if not exists uw_one_buyer on public.reservations(item_id);
create unique index if not exists uw_item_owner on public.wishlist_items(id,owner_id);
create index if not exists uw_owner_items on public.wishlist_items(owner_id,created_at);
create index if not exists uw_attempt_lookup on public.login_attempts(client_hash,attempted_at);
create index if not exists uw_old_attempts on public.login_attempts(attempted_at);
create index if not exists uw_session_expiry on public.app_sessions(expires_at);

alter table public.reservations alter column item_id set not null,
  alter column owner_id set not null, alter column reserved_by set not null;
alter table public.reservations drop constraint if exists uw_no_self;
alter table public.reservations add constraint uw_no_self check (owner_id <> reserved_by);
alter table public.reservations drop constraint if exists uw_true_owner;
alter table public.reservations add constraint uw_true_owner foreign key (item_id,owner_id)
  references public.wishlist_items(id,owner_id) on delete cascade;

-- Sliding window. Serialize each bucket across function instances. Only
-- permitted attempts consume rows, so rejected traffic cannot grow a bucket.
create or replace function public.uw_limit(p_client_hash text,p_max int,p_window int)
returns boolean language plpgsql set search_path = pg_catalog,public as $$
begin
  if p_client_hash is null or p_max not between 1 and 10000 or p_window not between 1 and 86400 then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('limit:' || p_client_hash,0));
  delete from public.login_attempts where attempted_at < now() - interval '1 day';
  if (select count(*) from public.login_attempts where client_hash=p_client_hash
      and attempted_at > now()-make_interval(secs=>p_window)) >= p_max then return false; end if;
  insert into public.login_attempts(client_hash,attempted_at) values(p_client_hash,now());
  return true;
end $$;

create or replace function public.uw_auth(p_code_hash text,p_device_hash text,p_session_hash text,
  p_name text default null,p_emoji text default null)
returns jsonb language plpgsql set search_path = pg_catalog,public as $$
declare
  c public.access_codes%rowtype;
  d public.devices%rowtype;
  person public.profiles%rowtype;
  denied constant jsonb := '{"status":"denied"}';
begin
  if p_code_hash is null or p_device_hash is null or p_session_hash is null then return denied; end if;
  perform pg_advisory_xact_lock(hashtextextended('device:' || p_device_hash,0));
  select * into c from public.access_codes where code_hash=p_code_hash and enabled for update;
  if not found then return denied; end if;
  select * into d from public.devices where device_token_hash=p_device_hash;
  if exists(select from public.uw_revoked_devices where device_token_hash=p_device_hash)
    or (d.id is not null and d.profile_id is distinct from c.profile_id)
    then return denied; end if;
  if c.profile_id is null then
    if p_name is null and p_emoji is null then return '{"status":"register"}'; end if;
    if p_name is null or p_emoji is null or char_length(trim(p_name)) not between 1 and 60
        or char_length(p_emoji) not between 1 and 32 then return denied; end if;
    insert into public.profiles(id,display_name,emoji,created_at)
      values(gen_random_uuid(),trim(p_name),p_emoji,now()) returning * into person;
    update public.access_codes set profile_id=person.id, allow_rebind=false where id=c.id;
  else
    if d.id is null and not c.allow_rebind then return denied; end if;
    select * into strict person from public.profiles where id=c.profile_id;
  end if;
  if d.id is null then
    insert into public.devices(profile_id,device_token_hash,created_at)
      values(person.id,p_device_hash,now()) returning * into d;
    update public.access_codes set allow_rebind=false where id=c.id;
  end if;
  delete from public.app_sessions where expires_at <= now() or device_id=d.id;
  insert into public.app_sessions(profile_id,device_id,session_token_hash,expires_at,created_at)
    values(person.id,d.id,p_session_hash,now()+interval '12 hours',now());
  return jsonb_build_object('status','ok','profile',jsonb_build_object(
    'id',person.id,'display_name',person.display_name,'emoji',person.emoji));
end $$;

create or replace function public.uw_session(p_session_hash text,p_device_hash text)
returns jsonb language sql stable set search_path = pg_catalog,public as $$
  select jsonb_build_object('id',p.id,'display_name',p.display_name,'emoji',p.emoji)
  from public.app_sessions s join public.devices d on d.id=s.device_id and d.profile_id=s.profile_id
  join public.profiles p on p.id=s.profile_id join public.access_codes c on c.profile_id=p.id
  where s.session_token_hash=p_session_hash and d.device_token_hash=p_device_hash
    and c.enabled and s.expires_at>now();
$$;

create or replace function public.uw_logout(p_session_hash text,p_device_hash text)
returns void language sql set search_path = pg_catalog,public as $$
  delete from public.app_sessions s using public.devices d where s.device_id=d.id
    and s.session_token_hash=p_session_hash and d.device_token_hash=p_device_hash;
$$;

create or replace function public.uw_lists(p_actor uuid) returns jsonb
language sql stable set search_path = pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'display_name',display_name,'emoji',emoji)
    order by lower(display_name),id),'[]'::jsonb) from public.profiles where id <> p_actor;
$$;

create or replace function public.uw_person(p_actor uuid,p_owner uuid) returns jsonb
language sql stable set search_path = pg_catalog,public as $$
  select jsonb_build_object('id',id,'display_name',display_name,'emoji',emoji)
    from public.profiles where id=p_owner and id<>p_actor;
$$;

create or replace function public.uw_items(p_actor uuid,p_owner uuid) returns jsonb
language plpgsql stable set search_path = pg_catalog,public as $$
begin
  if p_actor=p_owner then
    -- This branch never reads reservations. Keep an explicit response allowlist.
    return (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc,i.id),'[]'::jsonb)
      from (select id,item_name,product_url,image_url,price,notes,created_at
        from public.wishlist_items where owner_id=p_actor) i);
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc,i.id),'[]'::jsonb) from
    (select w.id,w.item_name,w.product_url,w.image_url,w.price,w.notes,w.created_at,
      case when r.item_id is null then 'available' when r.reserved_by=p_actor then 'mine'
        else 'locked' end as reservation
      from public.wishlist_items w left join public.reservations r on r.item_id=w.id
      where w.owner_id=p_owner) i);
end $$;

create or replace function public.uw_add(p_actor uuid,p_name text,p_url text,p_image text,p_price numeric,p_notes text)
returns uuid language plpgsql set search_path = pg_catalog,public as $$
declare new_id uuid := gen_random_uuid();
begin
  perform 1 from public.profiles where id=p_actor for update;
  if not found or p_name is null or char_length(trim(p_name)) not between 1 and 160
    or char_length(p_url)>2048 or char_length(p_image)>90000 or char_length(p_notes)>2000
    or p_price < 0 or p_price > 99999999.99
    or (select count(*) from public.wishlist_items where owner_id=p_actor)>=50 then
    raise exception 'Invalid item or wishlist limit reached' using errcode='22023';
  end if;
  insert into public.wishlist_items(id,owner_id,item_name,product_url,image_url,price,notes,created_at)
    values(new_id,p_actor,trim(p_name),p_url,p_image,p_price,p_notes,now());
  return new_id;
end $$;

create or replace function public.uw_delete(p_actor uuid,p_ids uuid[]) returns integer
language plpgsql set search_path = pg_catalog,public as $$
declare deleted integer;
begin
  if cardinality(p_ids) not between 1 and 50 then return 0; end if;
  -- Lock in stable order and remove children explicitly. Existing projects
  -- can have an earlier non-cascading foreign key on reservations.item_id.
  perform id from public.wishlist_items where owner_id=p_actor and id=any(p_ids) order by id for update;
  delete from public.reservations where owner_id=p_actor and item_id=any(p_ids);
  delete from public.wishlist_items where owner_id=p_actor and id=any(p_ids);
  get diagnostics deleted=row_count;
  return deleted;
end $$;

create or replace function public.uw_reserve(p_actor uuid,p_item uuid,p_want boolean)
returns text language plpgsql set search_path = pg_catalog,public as $$
declare actual_owner uuid;
begin
  select owner_id into actual_owner from public.wishlist_items where id=p_item for update;
  if not found or actual_owner=p_actor or p_actor is null or p_want is null then return 'denied'; end if;
  if p_want then
    insert into public.reservations(item_id,owner_id,reserved_by,created_at)
      values(p_item,actual_owner,p_actor,now())
      on conflict (item_id) do nothing;
    if exists(select from public.reservations where item_id=p_item and reserved_by=p_actor)
      then return 'ok'; end if;
    return 'conflict';
  end if;
  delete from public.reservations where item_id=p_item and reserved_by=p_actor;
  if exists(select from public.reservations where item_id=p_item) then return 'conflict'; end if;
  return 'ok';
end $$;

create or replace function public.uw_issue(p_code_hash text) returns boolean
language plpgsql set search_path = pg_catalog,public as $$
begin
  insert into public.access_codes(code_hash,enabled,created_at)
    values(p_code_hash,true,now()) on conflict(code_hash) do nothing;
  return found;
end $$;

create or replace function public.uw_reset(p_profile uuid) returns boolean
language plpgsql set search_path = pg_catalog,public as $$
begin
  update public.access_codes set allow_rebind=true where profile_id=p_profile and enabled;
  if not found then return false; end if;
  delete from public.app_sessions where profile_id=p_profile;
  insert into public.uw_revoked_devices(device_token_hash)
    select device_token_hash from public.devices where profile_id=p_profile on conflict do nothing;
  delete from public.devices where profile_id=p_profile;
  return true;
end $$;

-- Apply ACLs within the same transaction as function creation. These functions
-- rely on trusted server-supplied actor IDs; browser roles get no EXECUTE.
do $$
declare fn regprocedure; tbl regclass; seq_name text;
begin
  foreach tbl in array array['public.profiles'::regclass,'public.access_codes'::regclass,
    'public.devices'::regclass,'public.app_sessions'::regclass,'public.wishlist_items'::regclass,
    'public.reservations'::regclass,'public.login_attempts'::regclass,'public.uw_revoked_devices'::regclass] loop
    execute format('alter table %s enable row level security',tbl);
    execute format('revoke all privileges on %s from public,anon,authenticated',tbl);
    execute format('grant select,insert,update,delete on %s to service_role',tbl);
    if tbl <> 'public.uw_revoked_devices'::regclass then
      seq_name := pg_get_serial_sequence(tbl::text,'id');
      if seq_name is not null then
        execute format('grant usage on sequence %s to service_role',seq_name);
      end if;
    end if;
  end loop;
  foreach fn in array array['public.uw_limit(text,integer,integer)'::regprocedure,
    'public.uw_auth(text,text,text,text,text)'::regprocedure,'public.uw_session(text,text)'::regprocedure,
    'public.uw_logout(text,text)'::regprocedure,'public.uw_lists(uuid)'::regprocedure,
    'public.uw_person(uuid,uuid)'::regprocedure,'public.uw_items(uuid,uuid)'::regprocedure,
    'public.uw_add(uuid,text,text,text,numeric,text)'::regprocedure,'public.uw_delete(uuid,uuid[])'::regprocedure,
    'public.uw_reserve(uuid,uuid,boolean)'::regprocedure,'public.uw_issue(text)'::regprocedure,
    'public.uw_reset(uuid)'::regprocedure] loop
    execute format('revoke all privileges on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
end $$;
notify pgrst, 'reload schema';
commit;
