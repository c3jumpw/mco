-- RAMP 015: the Library. Resources grow from a short list of links into the company's knowledge base:
-- typed pages (SOP, checklist, prompt, template…), filed by department and tag, with sub-pages, drafts, a review date,
-- full-text search, and reading rights enforced in the database instead of in the app.
--
-- Apply after 001–014. Re-runnable. Nothing is deleted and no existing row changes meaning:
-- every existing resource stays published, for everyone, exactly as it reads today.
-- Statements that replace something existing (each needs the owner's OK) are marked "DESTRUCTIVE" below:
--   • ramp_resources_category_check is replaced by a superset (adds checklist, prompt, template);
--   • the policy ramp_resources_read is dropped and re-created, tighter: role-only and level-limited resources are now
--     hidden by the database from people they aren't for (until now the app hid them, the database didn't).

-- ───────────────────────── columns ─────────────────────────

alter table public.ramp_resources add column if not exists summary       text not null default '' check (length(summary) <= 400);
alter table public.ramp_resources add column if not exists icon          text not null default '' check (length(icon) <= 16);
alter table public.ramp_resources add column if not exists tags          text[] not null default '{}';
alter table public.ramp_resources add column if not exists department_id uuid references public.ramp_departments(id) on delete set null;
alter table public.ramp_resources add column if not exists parent_id     uuid references public.ramp_resources(id) on delete set null;
alter table public.ramp_resources add column if not exists min_level     text not null default 'trainee'
  check (min_level in ('admin','lead','mentor','employee','trainee'));
alter table public.ramp_resources add column if not exists status        text not null default 'published' check (status in ('draft','published'));
alter table public.ramp_resources add column if not exists reviewed_at   timestamptz;
alter table public.ramp_resources add column if not exists source        text not null default 'manual' check (source in ('manual','notion','clickup','import'));
alter table public.ramp_resources add column if not exists source_ref    text;
alter table public.ramp_resources add column if not exists source_path   text not null default '';
alter table public.ramp_resources add column if not exists has_body      boolean generated always as (length(btrim(body)) > 0) stored;
alter table public.ramp_resources add column if not exists fts           tsvector generated always as (
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
  setweight(to_tsvector('english', left(coalesce(body, ''), 200000)), 'C')) stored;

alter table public.ramp_resources drop constraint if exists ramp_resources_not_own_parent;
alter table public.ramp_resources add constraint ramp_resources_not_own_parent check (parent_id is null or parent_id <> id);

-- DESTRUCTIVE (owner OK needed): the category check is replaced by a superset.
alter table public.ramp_resources drop constraint if exists ramp_resources_category_check;
alter table public.ramp_resources add constraint ramp_resources_category_check
  check (category in ('policy','sop','guide','tool','checklist','prompt','template','other'));

create index if not exists ramp_resources_fts_idx    on public.ramp_resources using gin (fts);
create index if not exists ramp_resources_tags_idx   on public.ramp_resources using gin (tags);
create index if not exists ramp_resources_parent_idx on public.ramp_resources (parent_id);
create index if not exists ramp_resources_dept_idx   on public.ramp_resources (department_id);
-- One row per imported page, so importing the same export again updates instead of duplicating.
create unique index if not exists ramp_resources_source_key on public.ramp_resources (workspace_id, source, source_ref) where source_ref is not null;

-- Same-workspace foreign keys, as 007 does for every link between workspace tables.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ramp_resources_ws_id_key' and conrelid = 'public.ramp_resources'::regclass) then
    alter table public.ramp_resources add constraint ramp_resources_ws_id_key unique (workspace_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ramp_departments_ws_id_key' and conrelid = 'public.ramp_departments'::regclass) then
    alter table public.ramp_departments add constraint ramp_departments_ws_id_key unique (workspace_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ramp_resources_department_id_fkey_ws') then
    alter table public.ramp_resources add constraint ramp_resources_department_id_fkey_ws
      foreign key (workspace_id, department_id) references public.ramp_departments (workspace_id, id) on delete set null (department_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ramp_resources_parent_id_fkey_ws') then
    alter table public.ramp_resources add constraint ramp_resources_parent_id_fkey_ws
      foreign key (workspace_id, parent_id) references public.ramp_resources (workspace_id, id) on delete set null (parent_id);
  end if;
end $$;

-- ───────────────────────── who can read what ─────────────────────────

-- The caller's job role in the current workspace (postgres-owned, like ramp_me and ramp_my_rank).
create or replace function public.ramp_my_job_role() returns uuid
language sql stable security definer set search_path = '' as $$
  select job_role_id from public.ramp_members
  where auth_user_id = auth.uid() and status = 'active' and workspace_id = public.ramp_ws() limit 1
$$;
comment on function public.ramp_my_job_role() is 'RAMP: postgres-owned (bypasses RLS); filters by workspace itself.';
revoke all on function public.ramp_my_job_role() from public, anon;
grant execute on function public.ramp_my_job_role() to authenticated, ramp_owner;

-- DESTRUCTIVE (owner OK needed): the read policy is replaced.
--   Admins and owners: everything, drafts included.
--   Team members (owner … trainee): published resources at or below their access level, general or for their own job role.
--   Guests: published resources marked "Guests can see it". Clients: none, as before.
drop policy if exists ramp_resources_read on public.ramp_resources;
create policy ramp_resources_read on public.ramp_resources for select to authenticated using (
  (select public.ramp_my_rank()) <= 2
  or (status = 'published' and (
        ((select public.ramp_my_rank()) <= 6
          and (select public.ramp_my_rank()) <= public.ramp_rank(min_level)
          and (job_role_id is null or job_role_id = (select public.ramp_my_job_role())))
        or (guest_visible and (select public.ramp_my_rank()) = 7))));
