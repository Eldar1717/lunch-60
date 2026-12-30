-- Обед 60 Онлайн — схема базы и RPC-функции для Supabase.
-- Выполните весь файл в Supabase → SQL Editor → New query → Run.
-- Перед запуском при желании замените код офиса 'obed60' на свой.

create extension if not exists pgcrypto;

create table if not exists public.app_settings (
  key text primary key,
  value text not null
);

insert into public.app_settings(key, value)
values ('invite_code', 'obed60')
on conflict (key) do nothing;

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  login text not null unique,
  first_name text not null,
  last_name text not null,
  position text not null default '',
  photo text,
  pin_hash text not null,
  created_at timestamptz not null default now(),
  constraint employees_login_format check (login = lower(login) and login ~ '^[a-z0-9_.-]{3,24}$'),
  constraint employees_first_name_format check (first_name ~ '^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё ''-]{1,39}$'),
  constraint employees_last_name_format check (last_name ~ '^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё ''-]{1,39}$'),
  constraint employees_position_len check (char_length(position) <= 60),
  constraint employees_photo_len check (photo is null or (char_length(photo) <= 600000 and photo like 'data:image/%'))
);

create table if not exists public.lunch_sessions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  category text not null check (category in ('lunch', 'other')),
  reason text not null default '' check (char_length(reason) <= 60),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create unique index if not exists lunch_sessions_one_active_idx
  on public.lunch_sessions(employee_id) where ended_at is null;

create index if not exists lunch_sessions_employee_idx
  on public.lunch_sessions(employee_id, started_at desc);

create table if not exists public.employee_tokens (
  token_hash text primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  last_seen_at timestamptz not null default now()
);

create index if not exists employee_tokens_employee_idx on public.employee_tokens(employee_id);

create table if not exists public.login_attempts (
  attempt_key text primary key,
  fails integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- Прямой доступ к таблицам закрыт: клиент работает только через RPC ниже.
alter table public.app_settings enable row level security;
alter table public.employees enable row level security;
alter table public.lunch_sessions enable row level security;
alter table public.employee_tokens enable row level security;
alter table public.login_attempts enable row level security;

revoke all on table public.app_settings, public.employees, public.lunch_sessions, public.employee_tokens, public.login_attempts from anon, authenticated;

-- ---------- внутренние helpers (клиенту не выдаются) ----------

create or replace function public._token_hash(p_token text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

-- Начало текущих суток по Москве. Если офис в другом часовом поясе — замените Europe/Moscow здесь и в board_snapshot.
create or replace function public._day_start_msk()
returns timestamptz
language sql
stable
set search_path = public, extensions
as $$
  select (date_trunc('day', now() at time zone 'Europe/Moscow') at time zone 'Europe/Moscow');
$$;

create or replace function public._assert_invite(p_invite text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_invite text;
begin
  select value into v_invite from public.app_settings where key = 'invite_code';
  if v_invite is null or p_invite is null or btrim(p_invite) <> v_invite then
    raise exception 'Неверный код офиса. Уточните его у администратора.' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public._assert_not_locked(p_key text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_until timestamptz;
begin
  select locked_until into v_until from public.login_attempts where attempt_key = p_key;
  if v_until is not null and v_until > now() then
    raise exception 'Слишком много попыток. Повторите через минуту.' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public._register_fail(p_key text, p_limit integer default 5, p_lock_seconds integer default 60)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_fails integer;
begin
  insert into public.login_attempts(attempt_key, fails, updated_at)
  values (p_key, 0, now())
  on conflict (attempt_key) do update set updated_at = now();

  select fails into v_fails from public.login_attempts where attempt_key = p_key for update;
  v_fails := coalesce(v_fails, 0) + 1;

  if v_fails >= p_limit then
    update public.login_attempts
      set fails = 0, locked_until = now() + make_interval(secs => p_lock_seconds), updated_at = now()
      where attempt_key = p_key;
  else
    update public.login_attempts
      set fails = v_fails, locked_until = null, updated_at = now()
      where attempt_key = p_key;
  end if;
end;
$$;

create or replace function public._issue_token(p_employee_id uuid)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := encode(gen_random_bytes(32), 'hex');
begin
  delete from public.employee_tokens where employee_id = p_employee_id and expires_at <= now();
  insert into public.employee_tokens(token_hash, employee_id)
  values (public._token_hash(v_token), p_employee_id);
  return v_token;
end;
$$;

create or replace function public._uid_from_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid;
  v_hash text := public._token_hash(p_token);
begin
  if p_token is null or char_length(p_token) < 32 then
    raise exception 'Сессия недействительна. Войдите снова.' using errcode = '28000';
  end if;

  select employee_id into v_uid
  from public.employee_tokens
  where token_hash = v_hash and expires_at > now();

  if v_uid is null then
    raise exception 'Сессия истекла. Войдите снова.' using errcode = '28000';
  end if;

  update public.employee_tokens set last_seen_at = now() where token_hash = v_hash;
  return v_uid;
end;
$$;

create or replace function public._employee_state_json(p_emp public.employees, p_with_photo boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_day timestamptz := public._day_start_msk();
  v_active jsonb;
  v_lunch integer;
  v_other integer;
  v_state jsonb;
begin
  select coalesce(sum(greatest(0, floor(extract(epoch from (coalesce(s.ended_at, now()) - greatest(s.started_at, v_day)))))), 0)::integer
    into v_lunch
  from public.lunch_sessions s
  where s.employee_id = p_emp.id and s.category = 'lunch' and coalesce(s.ended_at, now()) > v_day;

  select coalesce(sum(greatest(0, floor(extract(epoch from (coalesce(s.ended_at, now()) - greatest(s.started_at, v_day)))))), 0)::integer
    into v_other
  from public.lunch_sessions s
  where s.employee_id = p_emp.id and s.category = 'other' and coalesce(s.ended_at, now()) > v_day;

  select jsonb_build_object(
    'id', s.id,
    'category', s.category,
    'reason', s.reason,
    'started_at_ms', floor(extract(epoch from s.started_at) * 1000)::bigint
  )
    into v_active
  from public.lunch_sessions s
  where s.employee_id = p_emp.id and s.ended_at is null
  limit 1;

  v_state := jsonb_build_object(
    'id', p_emp.id,
    'login', p_emp.login,
    'first_name', p_emp.first_name,
    'last_name', p_emp.last_name,
    'position', p_emp.position,
    'photo_hash', md5(coalesce(p_emp.photo, '')),
    'active', v_active,
    'used_lunch_seconds', v_lunch,
    'used_other_seconds', v_other,
    'server_now_ms', floor(extract(epoch from now()) * 1000)::bigint,
    'day', to_char(v_day at time zone 'Europe/Moscow', 'YYYY-MM-DD'),
    'timezone', 'Europe/Moscow'
  );

  if p_with_photo then
    v_state := v_state || jsonb_build_object('photo', p_emp.photo);
  end if;
  return v_state;
end;
$$;

-- ---------- публичные RPC ----------

create or replace function public.register_employee(
  p_first_name text,
  p_last_name text,
  p_login text,
  p_pin text,
  p_invite text,
  p_position text default '',
  p_photo text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_first text := btrim(coalesce(p_first_name, ''));
  v_last text := btrim(coalesce(p_last_name, ''));
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_pos text := btrim(coalesce(p_position, ''));
  v_photo text := nullif(btrim(coalesce(p_photo, '')), '');
  v_invite text;
  v_emp public.employees;
  v_token text;
  v_attempt_key text := 'reg:' || substr(md5(lower(btrim(coalesce(p_login, '')))), 1, 20);
begin
  if char_length(v_first) < 2 or char_length(v_first) > 40 or v_first !~ '^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё ''-]{1,39}$' then
    raise exception 'Имя — только буквы, пробел или дефис, от 2 до 40 символов.';
  end if;
  if char_length(v_last) < 2 or char_length(v_last) > 40 or v_last !~ '^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё ''-]{1,39}$' then
    raise exception 'Фамилия — только буквы, пробел или дефис, от 2 до 40 символов.';
  end if;
  if v_login !~ '^[a-z0-9_.-]{3,24}$' then
    raise exception 'Логин — от 3 до 24 символов: латинские буквы, цифры, точка, дефис или подчёркивание.';
  end if;
  -- PIN намеренно НЕ проверяется на уникальность: совпадение PIN у сотрудников не является ошибкой.
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    raise exception 'PIN — ровно 4 цифры.';
  end if;
  if char_length(v_pos) > 60 or (v_pos <> '' and v_pos !~ '^[A-Za-zА-Яа-яЁё0-9 .,()/-]{1,60}$') then
    raise exception 'Должность — до 60 символов: буквы, цифры, пробел и знаки . , ( ) / -.';
  end if;
  if v_photo is not null and (char_length(v_photo) > 600000 or v_photo not like 'data:image/%') then
    raise exception 'Фото слишком большое или в неверном формате.';
  end if;

  select value into v_invite from public.app_settings where key = 'invite_code';
  if v_invite is null or p_invite is null or btrim(p_invite) <> v_invite then
    raise exception 'Неверный код офиса. Уточните его у администратора.';
  end if;

  perform public._assert_not_locked(v_attempt_key);

  begin
    insert into public.employees(login, first_name, last_name, position, photo, pin_hash)
    values (v_login, v_first, v_last, v_pos, v_photo, crypt(p_pin, gen_salt('bf', 10)))
    returning * into v_emp;
  exception when unique_violation then
    perform public._register_fail(v_attempt_key, 10, 300);
    raise exception 'Этот логин уже используется. Придумайте другой.' using errcode = 'P0001';
  end;

  delete from public.login_attempts where attempt_key = v_attempt_key;
  v_token := public._issue_token(v_emp.id);
  return jsonb_build_object('token', v_token, 'state', public._employee_state_json(v_emp, true));
end;
$$;

create or replace function public.login_employee(p_login text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login text := lower(btrim(coalesce(p_login, '')));
  v_key text := 'login:' || lower(btrim(coalesce(p_login, '')));
  v_emp public.employees;
  v_token text;
begin
  if v_login = '' or coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    raise exception 'Неверный логин или PIN.' using errcode = 'P0001';
  end if;

  perform public._assert_not_locked(v_key);

  select * into v_emp from public.employees where login = v_login;

  if not found then
    perform public._register_fail(v_key, 5, 60);
    raise exception 'Неверный логин или PIN.' using errcode = 'P0001';
  end if;

  if v_emp.pin_hash is distinct from crypt(p_pin, v_emp.pin_hash) then
    perform public._register_fail(v_key, 5, 60);
    raise exception 'Неверный логин или PIN.' using errcode = 'P0001';
  end if;

  delete from public.login_attempts where attempt_key = v_key;
  v_token := public._issue_token(v_emp.id);
  return jsonb_build_object('token', v_token, 'state', public._employee_state_json(v_emp, true));
end;
$$;

create or replace function public.get_me(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid;
  v_emp public.employees;
begin
  v_uid := public._uid_from_token(p_token);
  select * into v_emp from public.employees where id = v_uid;
  if not found then
    raise exception 'Сессия недействительна. Войдите снова.' using errcode = '28000';
  end if;
  return public._employee_state_json(v_emp, true);
end;
$$;

create or replace function public.change_my_pin(p_token text, p_current_pin text, p_new_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid;
  v_emp public.employees;
  v_key text;
begin
  v_uid := public._uid_from_token(p_token);

  if coalesce(p_new_pin, '') !~ '^[0-9]{4}$' then
    raise exception 'Новый PIN — ровно 4 цифры.' using errcode = 'P0001';
  end if;
  if p_new_pin = p_current_pin then
    raise exception 'Новый PIN должен отличаться от текущего.' using errcode = 'P0001';
  end if;

  v_key := 'pin:' || v_uid::text;
  perform public._assert_not_locked(v_key);

  select * into v_emp from public.employees where id = v_uid;
  if v_emp.pin_hash is distinct from crypt(coalesce(p_current_pin, ''), v_emp.pin_hash) then
    perform public._register_fail(v_key, 5, 60);
    raise exception 'Текущий PIN неверный.' using errcode = 'P0001';
  end if;

  delete from public.login_attempts where attempt_key = v_key;
  update public.employees
    set pin_hash = crypt(p_new_pin, gen_salt('bf', 10))
    where id = v_uid;

  -- Оставляем только текущее устройство; остальные сессии завершаются.
  delete from public.employee_tokens
    where employee_id = v_uid and token_hash <> public._token_hash(p_token);

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.start_my_break(p_token text, p_reason text default '')
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_category text;
  v_emp public.employees;
begin
  v_uid := public._uid_from_token(p_token);

  if char_length(v_reason) > 60 or (v_reason <> '' and v_reason !~ '^[A-Za-zА-Яа-яЁё0-9 .,()/-]{1,60}$') then
    raise exception 'Причина — до 60 символов: буквы, цифры, пробел и знаки . , ( ) / -.';
  end if;

  v_category := case when v_reason = '' then 'lunch' else 'other' end;

  if exists (select 1 from public.lunch_sessions where employee_id = v_uid and ended_at is null) then
    raise exception 'У вас уже открыт перерыв.' using errcode = 'P0001';
  end if;

  begin
    insert into public.lunch_sessions(employee_id, category, reason)
    values (v_uid, v_category, v_reason);
  exception when unique_violation then
    raise exception 'У вас уже открыт перерыв.' using errcode = 'P0001';
  end;

  select * into v_emp from public.employees where id = v_uid;
  return public._employee_state_json(v_emp, true);
end;
$$;

create or replace function public.end_my_break(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid;
  v_emp public.employees;
begin
  v_uid := public._uid_from_token(p_token);

  update public.lunch_sessions
    set ended_at = now()
    where employee_id = v_uid and ended_at is null;

  if not found then
    raise exception 'Активный перерыв не найден.' using errcode = 'P0001';
  end if;

  select * into v_emp from public.employees where id = v_uid;
  return public._employee_state_json(v_emp, true);
end;
$$;

create or replace function public.logout_employee(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from public.employee_tokens where token_hash = public._token_hash(p_token);
  return jsonb_build_object('ok', true);
end;
$$;

-- TV-табло: только имя, должность, хеш фото, статус и минуты. Доступно по коду офиса.
drop function if exists public.board_snapshot();
create or replace function public.board_snapshot(p_invite text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_day timestamptz := public._day_start_msk();
  v_now_ms bigint := floor(extract(epoch from now()) * 1000)::bigint;
  v_emps jsonb;
begin
  perform public._assert_invite(p_invite);
  select coalesce(jsonb_agg(item order by sort_last, sort_first), '[]'::jsonb)
    into v_emps
  from (
    select
      e.last_name as sort_last,
      e.first_name as sort_first,
      jsonb_build_object(
        'id', e.id,
        'first_name', e.first_name,
        'last_name', e.last_name,
        'position', e.position,
        'photo_hash', md5(coalesce(e.photo, '')),
        'used_lunch_seconds', coalesce((
          select sum(greatest(0, floor(extract(epoch from (coalesce(s.ended_at, now()) - greatest(s.started_at, v_day))))))
          from public.lunch_sessions s
          where s.employee_id = e.id and s.category = 'lunch' and coalesce(s.ended_at, now()) > v_day
        ), 0)::integer,
        'used_other_seconds', coalesce((
          select sum(greatest(0, floor(extract(epoch from (coalesce(s.ended_at, now()) - greatest(s.started_at, v_day))))))
          from public.lunch_sessions s
          where s.employee_id = e.id and s.category = 'other' and coalesce(s.ended_at, now()) > v_day
        ), 0)::integer,
        'active', (
          select jsonb_build_object(
            'id', s.id,
            'category', s.category,
            'reason', s.reason,
            'started_at_ms', floor(extract(epoch from s.started_at) * 1000)::bigint
          )
          from public.lunch_sessions s
          where s.employee_id = e.id and s.ended_at is null
          limit 1
        )
      ) as item
    from public.employees e
  ) t;

  return jsonb_build_object(
    'server_now_ms', v_now_ms,
    'day', to_char(v_day at time zone 'Europe/Moscow', 'YYYY-MM-DD'),
    'timezone', 'Europe/Moscow',
    'employees', v_emps
  );
end;
$$;

drop function if exists public.get_employee_photo(uuid);
create or replace function public.get_employee_photo(p_employee_id uuid, p_invite text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_photo text;
begin
  perform public._assert_invite(p_invite);
  select photo into v_photo from public.employees where id = p_employee_id;
  return v_photo;
end;
$$;

-- Права: выполняем только перечисленные RPC, таблицы и helpers закрыты.
revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon, authenticated;

grant execute on function public.register_employee(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.login_employee(text, text) to anon, authenticated;
grant execute on function public.get_me(text) to anon, authenticated;
grant execute on function public.change_my_pin(text, text, text) to anon, authenticated;
grant execute on function public.start_my_break(text, text) to anon, authenticated;
grant execute on function public.end_my_break(text) to anon, authenticated;
grant execute on function public.logout_employee(text) to anon, authenticated;
grant execute on function public.board_snapshot(text) to anon, authenticated;
grant execute on function public.get_employee_photo(uuid, text) to anon, authenticated;

-- Необязательно: сделать проект активным сейчас, чтобы Supabase не поставил его на паузу.
select public.board_snapshot((select value from public.app_settings where key = 'invite_code'));
