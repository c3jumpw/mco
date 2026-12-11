import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase, errText, openFile } from '../lib/supabase';
import { q, useAsync, useTitle } from '../lib/hooks';
import { useMe } from '../lib/session';
import { RESOURCE_LIST_COLS, type ResourceRow } from '../lib/types';
import { CATS, hrefOf, isInternal, readerOf, type Cat } from '../lib/library';
import { Button, Card, Chip, EmptyState, ErrorBox, Icon, LinkButton, Notice, PageHeader, Pills, SearchInput, Select, Skeleton, useToast } from '../ui';

const PREVIEW = 8;

function kindOf(r: ResourceRow): { icon: string; hint: string } {
  if (r.has_body) return { icon: 'fileText', hint: r.summary || 'Read here' };
  if (isInternal(r.url)) return { icon: 'chevronRight', hint: r.summary || 'Opens in RAMP' };
  if (r.url.trim()) {
    let host = '';
    try { host = new URL(hrefOf(r.url)).host.replace(/^www\./, ''); } catch { /* keep it blank */ }
    return { icon: 'link', hint: r.summary || (host ? `Opens ${host}` : 'Opens in a new tab') };
  }
  if (r.file_path) return { icon: 'file', hint: r.summary || 'File' };
  return { icon: 'info', hint: 'Nothing attached yet' };
}

export default function Resources() {
  useTitle('Resources');
  const { me, isAdmin, isGuest } = useMe();
  const toast = useToast();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState<Cat | 'all'>('all');
  const [dept, setDept] = useState('');
  const [tag, setTag] = useState('');
  const [inText, setInText] = useState<Set<string> | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const { data, error, reload } = useAsync(async () => {
    const [resources, roles, departments] = await Promise.all([
      q<ResourceRow[]>(supabase.from('ramp_resources').select(RESOURCE_LIST_COLS).order('sort').order('title')),
      q<{ id: string; title: string }[]>(supabase.from('ramp_job_roles').select('id, title')).catch(() => []),
      q<{ id: string; name: string }[]>(supabase.from('ramp_departments').select('id, name').order('name')).catch(() => []),
    ]);
    return { resources, roles, departments };
  }, [me.id]);

  // Titles, summaries and tags are searched here; the words inside each page are searched by the database.
  const term = search.trim().toLowerCase();
  useEffect(() => {
    if (term.length < 3) { setInText(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      const r = await supabase.from('ramp_resources').select('id').textSearch('fts', term, { type: 'websearch', config: 'english' }).limit(300);
      if (live) setInText(r.error ? null : new Set((r.data || []).map((x) => x.id as string)));
    }, 280);
    return () => { live = false; clearTimeout(t); };
  }, [term]);

  // The database already returns only what this person may read. Admins also get drafts and other roles' pages.
  const mine = data?.resources || [];
  const filtering = !!term || !!dept || !!tag;
  const shown = useMemo(() => mine.filter((r) =>
    (cat === 'all' || r.category === cat)
    && (!dept || r.department_id === dept)
    && (!tag || r.tags.includes(tag))
    && (term ? r.title.toLowerCase().includes(term) || r.summary.toLowerCase().includes(term) || r.tags.some((t) => t.toLowerCase().includes(term)) || !!inText?.has(r.id)
      : filtering || !r.parent_id)), [mine, cat, dept, tag, term, inText, filtering]);

  const roleName = (rid: string) => data?.roles.find((x) => x.id === rid)?.title || 'one role';
  const deptName = (id: string | null) => data?.departments.find((x) => x.id === id)?.name;
  const usedDepts = (data?.departments || []).filter((d) => mine.some((r) => r.department_id === d.id));
  const tags = useMemo(() => {
    const n: Record<string, number> = {};
    mine.forEach((r) => r.tags.forEach((t) => { n[t] = (n[t] || 0) + 1; }));
    return Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40);
  }, [mine]);
  const kids = useMemo(() => {
    const n: Record<string, number> = {};
    mine.forEach((r) => { if (r.parent_id) n[r.parent_id] = (n[r.parent_id] || 0) + 1; });
    return n;
  }, [mine]);

  async function openRes(r: ResourceRow) {
    if (r.has_body) { navigate(`/resources/${r.id}`); return; }
    if (r.file_path) {
      try { await openFile(r.file_path); } catch (e) { toast(errText(e), 'bad'); }
      return;
    }
    toast('This resource doesn’t have anything attached yet.', 'bad');
  }

  const header = (
    <PageHeader title="Resources" subtitle="Your team’s library: policies, SOPs, checklists, templates, prompts and tools."
      actions={isAdmin ? <LinkButton to="/admin/resources" icon="pen">Manage resources</LinkButton> : undefined} />
  );

  if (error && !data) return <div className="flex flex-col gap-6">{header}<ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <div className="flex flex-col gap-6">{header}<Skeleton rows={5} /></div>;

  const usedCats = CATS.filter((c) => mine.some((r) => r.category === c.value));
  const clear = () => { setSearch(''); setCat('all'); setDept(''); setTag(''); };

  return (
    <div className="flex flex-col gap-6">
      {header}
      {isGuest && <Notice>You’re seeing only the items shared with your guest access.</Notice>}

      {mine.length === 0 ? (
        <Card>
          <EmptyState icon="folder" title="No resources yet"
            body={isAdmin ? 'Add your handbook, policies, SOPs and tool guides so everyone can find them in one place, or bring them over from Notion.' : 'Your admins haven’t added any resources yet. Check back soon, or ask your mentor where to find what you need.'}
            action={isAdmin ? <LinkButton to="/admin/resources" variant="primary" icon="plus">Add resources</LinkButton> : undefined} />
        </Card>
      ) : (
        <>
          <div className="flex flex-col gap-3">
            <SearchInput value={search} onChange={setSearch} placeholder="Search titles and the text inside pages…" label="Search resources" />
            {usedCats.length > 1 && (
              <div className="overflow-x-auto scrollbar-none -mx-4 px-4 md:mx-0 md:px-0">
                <Pills label="Category" value={cat} onChange={setCat} dark size="sm"
                  options={[{ value: 'all' as const, label: 'All' }, ...usedCats.map((c) => ({ value: c.value, label: c.label }))]} />
              </div>
            )}
            {(usedDepts.length > 0 || tags.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                {usedDepts.length > 0 && (
                  <Select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)}>
                    <option value="">All departments</option>
                    {usedDepts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                )}
                {tags.length > 0 && (
                  <Select aria-label="Topic" value={tag} onChange={(e) => setTag(e.target.value)}>
                    <option value="">All topics</option>
                    {tags.map(([t, n]) => <option key={t} value={t}>{t} ({n})</option>)}
                  </Select>
                )}
              </div>
            )}
          </div>

          {shown.length === 0 ? (
            <Card>
              <EmptyState icon="search" title="Nothing matches"
                body={term ? `No resources match “${search.trim()}” with these filters.` : 'There’s nothing here with these filters yet.'}
                action={<Button onClick={clear}>Show everything</Button>} />
            </Card>
          ) : (
            CATS.map((c) => {
              const all = shown.filter((r) => r.category === c.value);
              if (!all.length) return null;
              const capped = cat === 'all' && !filtering && !expanded[c.value] && all.length > PREVIEW;
              const items = capped ? all.slice(0, PREVIEW) : all;
              return (
                <section key={c.value} className="flex flex-col gap-2.5" aria-labelledby={`res-${c.value}`}>
                  <h2 id={`res-${c.value}`} className="font-display text-lg font-semibold">{c.heading} <span className="text-muted font-normal text-[15px]">{all.length}</span></h2>
                  <Card padded={false} className="overflow-hidden">
                    <ul>
                      {items.map((r) => {
                        const k = kindOf(r);
                        const mineRole = !!r.job_role_id && r.job_role_id === me.job_role_id;
                        const external = !r.has_body && !!r.url.trim() && !isInternal(r.url);
                        const inner = (
                          <>
                            <span className="w-10 h-10 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0 text-lg">{r.icon || <Icon name={k.icon} size={19} />}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-[15px] font-semibold leading-snug break-words">{r.title}</span>
                              <span className="block text-[13px] text-muted truncate">{k.hint}{kids[r.id] ? ` · ${kids[r.id]} sub-${kids[r.id] === 1 ? 'page' : 'pages'}` : ''}</span>
                            </span>
                            <span className="hidden sm:flex flex-wrap justify-end gap-1.5 max-w-[45%]">
                              {r.required && <Chip tone="warn">Required</Chip>}
                              {mineRole && <Chip tone="brand">Your role</Chip>}
                              {r.department_id && !dept && deptName(r.department_id) && <Chip>{deptName(r.department_id)}</Chip>}
                              {isAdmin && r.status === 'draft' && <Chip tone="warn">Draft</Chip>}
                              {isAdmin && r.min_level !== 'trainee' && <Chip tone="dark" icon="lock">{readerOf(r.min_level).short}</Chip>}
                              {isAdmin && r.job_role_id && !mineRole && <Chip>For {roleName(r.job_role_id)}</Chip>}
                              {isAdmin && r.guest_visible && <Chip>Guests</Chip>}
                            </span>
                            <Icon name={external ? 'link' : 'chevronRight'} size={18} className="text-muted" />
                          </>
                        );
                        const cls = 'flex items-center gap-3 w-full min-h-16 px-4 py-3 text-left text-ink no-underline hover:bg-bg cursor-pointer';
                        return (
                          <li key={r.id} className="border-t border-line-2 first:border-t-0">
                            {r.has_body ? <Link to={`/resources/${r.id}`} className={cls}>{inner}</Link>
                              : isInternal(r.url) ? <Link to={r.url.trim()} className={cls}>{inner}</Link>
                              : external ? <a href={hrefOf(r.url)} target="_blank" rel="noopener noreferrer" className={cls}>{inner}<span className="sr-only">(opens in a new tab)</span></a>
                              : <button type="button" onClick={() => openRes(r)} className={cls}>{inner}</button>}
                          </li>
                        );
                      })}
                    </ul>
                    {capped && (
                      <button type="button" onClick={() => setExpanded((e) => ({ ...e, [c.value]: true }))} className="w-full min-h-12 border-t border-line-2 text-sm font-semibold text-brand-ink hover:bg-bg cursor-pointer">
                        Show all {all.length} {c.label.toLowerCase()}
                      </button>
                    )}
                  </Card>
                </section>
              );
            })
          )}
        </>
      )}
    </div>
  );
}
