-- QR table assignment module. Independent from photo galleries and digital invitations.
-- Tables are intentionally not exposed through the Data API; all access goes through scoped RPCs.

create table if not exists public.table_assignment_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 140),
  event_date date,
  public_slug text not null unique,
  organizer_token_hash bytea not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.table_assignment_tables (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.table_assignment_events(id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 60),
  capacity integer check (capacity is null or capacity between 1 and 500),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, label),
  unique (event_id, id)
);

create table if not exists public.table_assignment_guests (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.table_assignment_events(id) on delete cascade,
  table_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 140),
  family_group text not null default '' check (char_length(family_group) <= 100),
  phone text not null default '' check (char_length(phone) <= 30),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint table_assignment_guest_table_fk
    foreign key (event_id, table_id)
    references public.table_assignment_tables(event_id, id)
    on delete set null (table_id)
);

create index if not exists table_assignment_tables_order_idx
  on public.table_assignment_tables(event_id, sort_order, label);
create index if not exists table_assignment_guests_event_name_idx
  on public.table_assignment_guests(event_id, lower(name));
create index if not exists table_assignment_guests_event_table_idx
  on public.table_assignment_guests(event_id, table_id);
create index if not exists table_assignment_guests_family_idx
  on public.table_assignment_guests(event_id, lower(family_group));

alter table public.table_assignment_events enable row level security;
alter table public.table_assignment_tables enable row level security;
alter table public.table_assignment_guests enable row level security;
revoke all on public.table_assignment_events, public.table_assignment_tables, public.table_assignment_guests from public, anon, authenticated;
grant all on public.table_assignment_events, public.table_assignment_tables, public.table_assignment_guests to service_role;

-- Private helper: organizer tokens are validated server-side and never returned by read/list functions.
create or replace function public.ta_is_organizer(p_event_id uuid, p_token text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.table_assignment_events e
    where e.id = p_event_id and e.organizer_token_hash = extensions.digest(p_token, 'sha256') and e.active
  );
$$;

create or replace function public.ta_create_event(p_title text, p_event_date date default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_token text;
  v_slug text;
begin
  if p_title is null or char_length(btrim(p_title)) not between 1 and 140 then
    raise exception 'El nombre del evento debe tener entre 1 y 140 caracteres';
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_slug := encode(extensions.gen_random_bytes(9), 'hex');
  insert into public.table_assignment_events(title, event_date, public_slug, organizer_token_hash)
  values (btrim(p_title), p_event_date, v_slug, extensions.digest(v_token, 'sha256'))
  returning id into v_id;
  return jsonb_build_object('event_id', v_id, 'organizer_token', v_token, 'public_slug', v_slug);
end;
$$;

create or replace function public.ta_get_event(p_event_id uuid, p_organizer_token text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare v_result jsonb;
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then
    raise exception 'No autorizado';
  end if;
  select jsonb_build_object(
    'event', jsonb_build_object('id', e.id, 'title', e.title, 'event_date', e.event_date, 'public_slug', e.public_slug, 'active', e.active),
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'capacity', t.capacity, 'sort_order', t.sort_order,
        'guest_count', (select count(*) from public.table_assignment_guests g where g.table_id = t.id)
      ) order by t.sort_order, t.label)
      from public.table_assignment_tables t where t.event_id = e.id
    ), '[]'::jsonb),
    'guests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'name', g.name, 'family_group', g.family_group, 'phone', g.phone, 'table_id', g.table_id
      ) order by lower(g.family_group), lower(g.name))
      from public.table_assignment_guests g where g.event_id = e.id
    ), '[]'::jsonb)
  ) into v_result
  from public.table_assignment_events e where e.id = p_event_id;
  return v_result;
end;
$$;

create or replace function public.ta_save_table(
  p_event_id uuid, p_organizer_token text, p_table_id uuid default null,
  p_label text default '', p_capacity integer default null, p_sort_order integer default 0
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  if p_label is null or char_length(btrim(p_label)) not between 1 and 60 then raise exception 'Nombre de mesa no válido'; end if;
  if p_capacity is not null and p_capacity not between 1 and 500 then raise exception 'Capacidad no válida'; end if;
  if p_table_id is null then
    insert into public.table_assignment_tables(event_id, label, capacity, sort_order)
    values (p_event_id, btrim(p_label), p_capacity, coalesce(p_sort_order, 0)) returning id into v_id;
  else
    update public.table_assignment_tables
    set label = btrim(p_label), capacity = p_capacity, sort_order = coalesce(p_sort_order, 0), updated_at = now()
    where id = p_table_id and event_id = p_event_id returning id into v_id;
    if v_id is null then raise exception 'Mesa no encontrada'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.ta_delete_table(p_event_id uuid, p_organizer_token text, p_table_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  delete from public.table_assignment_tables where id = p_table_id and event_id = p_event_id;
  return found;
end;
$$;

create or replace function public.ta_save_guest(
  p_event_id uuid, p_organizer_token text, p_guest_id uuid default null,
  p_name text default '', p_family_group text default '', p_phone text default ''
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 140 then raise exception 'Nombre no válido'; end if;
  if char_length(coalesce(p_family_group, '')) > 100 or char_length(coalesce(p_phone, '')) > 30 then raise exception 'Datos demasiado largos'; end if;
  if p_guest_id is null then
    insert into public.table_assignment_guests(event_id, name, family_group, phone)
    values (p_event_id, btrim(p_name), btrim(coalesce(p_family_group, '')), btrim(coalesce(p_phone, '')))
    returning id into v_id;
  else
    update public.table_assignment_guests
    set name = btrim(p_name), family_group = btrim(coalesce(p_family_group, '')),
        phone = btrim(coalesce(p_phone, '')), updated_at = now()
    where id = p_guest_id and event_id = p_event_id returning id into v_id;
    if v_id is null then raise exception 'Invitado no encontrado'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.ta_delete_guest(p_event_id uuid, p_organizer_token text, p_guest_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  delete from public.table_assignment_guests where id = p_guest_id and event_id = p_event_id;
  return found;
end;
$$;

create or replace function public.ta_assign_guests(
  p_event_id uuid, p_organizer_token text, p_guest_ids uuid[], p_table_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare v_count integer; v_capacity integer; v_total integer; v_label text;
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  if p_guest_ids is null or cardinality(p_guest_ids) = 0 or cardinality(p_guest_ids) > 500 then
    raise exception 'Selecciona entre 1 y 500 invitados';
  end if;
  if p_table_id is not null then
    select capacity, label into v_capacity, v_label from public.table_assignment_tables
    where id = p_table_id and event_id = p_event_id;
    if not found then raise exception 'Mesa no encontrada'; end if;
  end if;
  update public.table_assignment_guests
  set table_id = p_table_id, updated_at = now()
  where event_id = p_event_id and id = any(p_guest_ids);
  get diagnostics v_count = row_count;
  if v_count <> cardinality(p_guest_ids) then raise exception 'Uno o más invitados no pertenecen a este evento'; end if;
  if p_table_id is not null then
    select count(*) into v_total from public.table_assignment_guests where event_id = p_event_id and table_id = p_table_id;
  else
    v_total := 0;
  end if;
  return jsonb_build_object('updated', v_count, 'table_label', v_label, 'capacity', v_capacity,
    'guest_count', v_total, 'over_capacity', (v_capacity is not null and v_total > v_capacity));
end;
$$;

create or replace function public.ta_lookup_guest(p_public_slug text, p_guest_name text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare v_event_id uuid; v_count integer; v_name text; v_table text;
begin
  if p_public_slug is null or p_guest_name is null or char_length(btrim(p_guest_name)) not between 1 and 140 then
    return jsonb_build_object('status', 'not_found');
  end if;
  select id into v_event_id from public.table_assignment_events
  where public_slug = p_public_slug and active
    and (event_date is null or event_date >= current_date);
  if v_event_id is null then return jsonb_build_object('status', 'not_found'); end if;
  select count(*) into v_count from public.table_assignment_guests
  where event_id = v_event_id and lower(btrim(name)) = lower(btrim(p_guest_name));
  if v_count = 0 then return jsonb_build_object('status', 'not_found'); end if;
  if v_count > 1 then return jsonb_build_object('status', 'ambiguous'); end if;
  select g.name, t.label into v_name, v_table
  from public.table_assignment_guests g
  left join public.table_assignment_tables t on t.id = g.table_id and t.event_id = g.event_id
  where g.event_id = v_event_id and lower(btrim(g.name)) = lower(btrim(p_guest_name))
  limit 1;
  if v_table is null then return jsonb_build_object('status', 'unassigned', 'guest_name', v_name); end if;
  return jsonb_build_object('status', 'assigned', 'guest_name', v_name, 'table_label', v_table);
end;
$$;

-- No direct table access. Public clients can call only the narrowly-scoped RPC endpoints.
revoke all on function public.ta_is_organizer(uuid, text) from public, anon, authenticated;
revoke all on function public.ta_create_event(text, date) from public;
revoke all on function public.ta_get_event(uuid, text) from public;
revoke all on function public.ta_save_table(uuid, text, uuid, text, integer, integer) from public;
revoke all on function public.ta_delete_table(uuid, text, uuid) from public;
revoke all on function public.ta_save_guest(uuid, text, uuid, text, text, text) from public;
revoke all on function public.ta_delete_guest(uuid, text, uuid) from public;
revoke all on function public.ta_assign_guests(uuid, text, uuid[], uuid) from public;
revoke all on function public.ta_lookup_guest(text, text) from public;
grant execute on function public.ta_create_event(text, date) to anon, authenticated;
grant execute on function public.ta_get_event(uuid, text) to anon, authenticated;
grant execute on function public.ta_save_table(uuid, text, uuid, text, integer, integer) to anon, authenticated;
grant execute on function public.ta_delete_table(uuid, text, uuid) to anon, authenticated;
grant execute on function public.ta_save_guest(uuid, text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.ta_delete_guest(uuid, text, uuid) to anon, authenticated;
grant execute on function public.ta_assign_guests(uuid, text, uuid[], uuid) to anon, authenticated;
grant execute on function public.ta_lookup_guest(text, text) to anon, authenticated;


create or replace function public.ta_get_public_event_title(p_public_slug text)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('title', e.title)
  from public.table_assignment_events e
  where e.public_slug = p_public_slug and e.active and (e.event_date is null or e.event_date >= current_date);
$$;
revoke all on function public.ta_get_public_event_title(text) from public;
grant execute on function public.ta_get_public_event_title(text) to anon, authenticated;


create or replace function public.ta_import_guests(
  p_event_id uuid, p_organizer_token text, p_guests jsonb
) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare v_count integer;
begin
  if not public.ta_is_organizer(p_event_id, p_organizer_token) then raise exception 'No autorizado'; end if;
  if jsonb_typeof(p_guests) <> 'array' or jsonb_array_length(p_guests) < 1 or jsonb_array_length(p_guests) > 500 then
    raise exception 'El archivo debe contener entre 1 y 500 invitados';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_guests) x
    where char_length(btrim(coalesce(x->>'name',''))) not between 1 and 140
       or char_length(coalesce(x->>'family_group','')) > 100
       or char_length(coalesce(x->>'phone','')) > 30
  ) then raise exception 'Hay filas con datos no válidos'; end if;
  insert into public.table_assignment_guests(event_id, name, family_group, phone)
  select p_event_id, btrim(x->>'name'), btrim(coalesce(x->>'family_group','')), btrim(coalesce(x->>'phone',''))
  from jsonb_array_elements(p_guests) x;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.ta_import_guests(uuid, text, jsonb) from public;
grant execute on function public.ta_import_guests(uuid, text, jsonb) to anon, authenticated;
