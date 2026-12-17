export const fixture = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create table profiles(id uuid primary key,display_name text not null,emoji text not null,created_at timestamptz);
  create table access_codes(id uuid primary key,code_hash text unique not null,profile_id uuid references profiles,enabled boolean not null,created_at timestamptz);
  create table devices(id uuid primary key,profile_id uuid unique not null references profiles,device_token_hash text not null,created_at timestamptz);
  create table wishlist_items(id uuid primary key,owner_id uuid not null references profiles,item_name text not null,product_url text,image_url text,price numeric,notes text,created_at timestamptz);
  create table reservations(id uuid primary key,item_id uuid references wishlist_items,owner_id uuid references profiles,reserved_by uuid references profiles,created_at timestamptz);
  create table login_attempts(id bigserial primary key,client_hash text not null,attempted_at timestamptz);
  create table app_sessions(id uuid primary key,profile_id uuid references profiles,device_id uuid references devices,session_token_hash text,expires_at timestamptz,created_at timestamptz);
`;
