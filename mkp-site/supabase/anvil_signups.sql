-- The Anvil sign-ups on their way to MKC Core (api/_anvil.js).
--
-- Two jobs: hold a sign-up until Core has taken it, so an outage never loses
-- one, and count sign-ups per hour across every copy of the function.
-- The email is wiped as soon as Core has the person; addresses used for the
-- hourly count are stored only as keyed hashes. Service role only.

create table if not exists public.anvil_signups (
  ref          text primary key,
  created_at   timestamptz not null default now(),
  email        text,
  page         text,
  ip_hash      text not null,
  mailbox_hash text not null,
  status       text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts     integer not null default 1,
  next_try_at  timestamptz,
  clickup_done boolean not null default false,
  last_answer  text
);

create index if not exists anvil_signups_due  on public.anvil_signups (next_try_at) where status = 'pending';
create index if not exists anvil_signups_ip   on public.anvil_signups (ip_hash, created_at);
create index if not exists anvil_signups_mbox on public.anvil_signups (mailbox_hash, created_at);

alter table public.anvil_signups enable row level security;
revoke all on public.anvil_signups from anon, authenticated;
grant select, insert, update, delete on public.anvil_signups to service_role;

-- Takes a sign-up unless its internet address or its mailbox already has five
-- in the last hour. The lock makes simultaneous sign-ups wait their turn, so a
-- burst cannot slip past the count. Due again in five minutes in case the
-- function dies before it can say how it went.
create or replace function public.anvil_begin(p_ref text, p_email text, p_page text, p_ip text, p_mailbox text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('anvil_signups'));
  if (select count(*) from public.anvil_signups
      where ip_hash = p_ip and created_at > now() - interval '1 hour') >= 5
  or (select count(*) from public.anvil_signups
      where mailbox_hash = p_mailbox and created_at > now() - interval '1 hour') >= 5 then
    return false;
  end if;
  insert into public.anvil_signups (ref, email, page, ip_hash, mailbox_hash, next_try_at)
  values (p_ref, p_email, p_page, p_ip, p_mailbox, now() + interval '5 minutes');
  return true;
end $$;

-- Hands out what is due, each row to one caller only, and clears out old rows.
create or replace function public.anvil_due(p_limit integer default 5)
returns setof public.anvil_signups language plpgsql set search_path = '' as $$
begin
  delete from public.anvil_signups where status <> 'pending' and created_at < now() - interval '30 days';
  return query
    update public.anvil_signups s
       set attempts = s.attempts + 1, next_try_at = now() + interval '10 minutes'
     where s.ref in (
       select d.ref from public.anvil_signups d
        where d.status = 'pending' and d.next_try_at <= now()
        order by d.next_try_at limit p_limit for update skip locked)
    returning s.*;
end $$;

revoke all on function public.anvil_begin(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.anvil_due(integer) from public, anon, authenticated;
grant execute on function public.anvil_begin(text, text, text, text, text) to service_role;
grant execute on function public.anvil_due(integer) to service_role;
