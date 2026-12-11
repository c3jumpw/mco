import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase, errText, openFile } from '../lib/supabase';
import { q, useAsync, useTitle } from '../lib/hooks';
import { useMe } from '../lib/session';
import { RESOURCE_LIST_COLS, type Resource as Res, type ResourceRow } from '../lib/types';
import { catOf, hrefOf, readerOf, reviewState } from '../lib/library';
import { Markdown, headingsOf } from '../lib/md';
import { ago, fmtDate } from '../lib/util';
import { BackLink, Button, Card, Chip, EmptyState, ErrorBox, Icon, LinkButton, Notice, Skeleton, useToast } from '../ui';

export default function ResourcePage() {
  const { id = '' } = useParams();
  const { isAdmin } = useMe();
  const toast = useToast();
  const [marking, setMarking] = useState(false);

  const { data, error, reload, setData } = useAsync(async () => {
    const page = await q<Res | null>(supabase.from('ramp_resources').select('*').eq('id', id).maybeSingle());
    if (!page) return { page: null, children: [] as ResourceRow[], parent: null as { id: string; title: string } | null, dept: '', role: '' };
    const [children, parent, dept, role] = await Promise.all([
      q<ResourceRow[]>(supabase.from('ramp_resources').select(RESOURCE_LIST_COLS).eq('parent_id', id).order('sort').order('title')),
      page.parent_id ? q<{ id: string; title: string } | null>(supabase.from('ramp_resources').select('id, title').eq('id', page.parent_id).maybeSingle()) : null,
      page.department_id ? q<{ name: string } | null>(supabase.from('ramp_departments').select('name').eq('id', page.department_id).maybeSingle()).then((d) => d?.name || '') : '',
      page.job_role_id ? q<{ title: string } | null>(supabase.from('ramp_job_roles').select('title').eq('id', page.job_role_id).maybeSingle()).then((r) => r?.title || '') : '',
    ]);
    return { page, children, parent, dept, role };
  }, [id]);

  const page = data?.page;
  useTitle(page?.title || 'Resources');
  const heads = useMemo(() => (page ? headingsOf(page.body).filter((h) => h.level <= 3) : []), [page]);
  const back = data?.parent ? { to: `/resources/${data.parent.id}`, label: data.parent.title } : { to: '/resources', label: 'Resources' };

  if (error && !data) return <div className="flex flex-col gap-6"><BackLink to="/resources">Resources</BackLink><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <div className="flex flex-col gap-6"><BackLink to="/resources">Resources</BackLink><Skeleton rows={6} /></div>;
  if (!page) {
    return (
      <div className="flex flex-col gap-6">
        <BackLink to="/resources">Resources</BackLink>
        <Card><EmptyState icon="lock" title="This page isn’t available" body="It may have been removed, or it’s only for certain roles. Ask your admin if you think you should see it."
          action={<LinkButton to="/resources" variant="primary">Back to Resources</LinkButton>} /></Card>
      </div>
    );
  }

  const cat = catOf(page.category);
  const review = reviewState(page);

  async function markReviewed() {
    setMarking(true);
    const now = new Date().toISOString();
    const { error: e } = await supabase.from('ramp_resources').update({ reviewed_at: now }).eq('id', page!.id);
    setMarking(false);
    if (e) { toast(errText(e), 'bad'); return; }
    setData({ ...data!, page: { ...page!, reviewed_at: now } });
    toast('Marked as reviewed today.');
  }
  async function copyText() {
    try { await navigator.clipboard.writeText(page!.body); toast('Copied.'); } catch { toast('Couldn’t copy. Select the text and copy it instead.', 'bad'); }
  }
  async function open(path: string) {
    try { await openFile(path); } catch (e) { toast(errText(e), 'bad'); }
  }

  return (
    <div className="flex flex-col gap-5">
      <BackLink to={back.to}>{back.label}</BackLink>
      <header className="flex flex-col gap-3 rise">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs font-bold tracking-[0.08em] uppercase text-brand-ink mb-1">{cat.one}{data.dept ? ` · ${data.dept}` : ''}</p>
            <h1 className="font-display text-[28px] leading-tight font-bold tracking-tight break-words">{page.icon ? `${page.icon} ` : ''}{page.title}</h1>
            {page.summary && <p className="text-[15px] text-muted mt-1.5 leading-relaxed max-w-2xl">{page.summary}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {(page.category === 'prompt' || page.category === 'template') && page.has_body && <Button icon="copy" onClick={copyText}>Copy text</Button>}
            {isAdmin && <LinkButton to={`/admin/resources?edit=${page.id}`} icon="pen">Edit</LinkButton>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {page.required && <Chip tone="warn">Required reading</Chip>}
          {page.status === 'draft' && <Chip tone="warn">Draft: only admins see this</Chip>}
          {isAdmin && page.min_level !== 'trainee' && <Chip tone="dark" icon="lock">{readerOf(page.min_level).short}</Chip>}
          {isAdmin && data.role && <Chip tone="brand">For {data.role}</Chip>}
          {page.tags.map((t) => <Chip key={t}>{t}</Chip>)}
          <span className="text-[13px] text-muted ml-1">Updated {ago(page.updated_at)}{page.reviewed_at ? ` · Reviewed ${fmtDate(page.reviewed_at, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}</span>
        </div>
      </header>

      {isAdmin && review !== 'ok' && (
        <Notice tone="warn" icon="clock">
          <div className="flex flex-wrap items-center gap-3">
            <span>{review === 'never' ? 'Nobody has confirmed this page is still how the work is done.' : 'This page was last reviewed more than six months ago.'} Read it through, fix what’s changed, then mark it reviewed.</span>
            <Button size="sm" loading={marking} onClick={markReviewed}>Mark reviewed</Button>
          </div>
        </Notice>
      )}

      <div className="flex flex-col lg:flex-row gap-5 items-start">
        <div className="min-w-0 flex-1 w-full flex flex-col gap-5">
          {page.has_body && <Card as="article" className="md:p-7"><Markdown text={page.body} /></Card>}
          {(page.url.trim() || page.file_path) && (
            <div className="flex flex-wrap gap-2">
              {page.url.trim() && (page.url.trim().startsWith('/')
                ? <LinkButton to={page.url.trim()} variant="primary" iconRight="chevronRight">Open in RAMP</LinkButton>
                : <a href={hrefOf(page.url)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl text-[15px] font-semibold no-underline bg-card text-ink border border-[#C9CED6] hover:bg-chip"><Icon name="link" size={18} />Open link</a>)}
              {page.file_path && <Button icon="download" onClick={() => open(page.file_path!)}>Open file</Button>}
            </div>
          )}
          {data.children.length > 0 && (
            <section className="flex flex-col gap-2.5" aria-labelledby="res-sub">
              <h2 id="res-sub" className="font-display text-lg font-semibold">In this section</h2>
              <Card padded={false} className="overflow-hidden">
                <ul>
                  {data.children.map((c) => (
                    <li key={c.id} className="border-t border-line-2 first:border-t-0">
                      <Link to={`/resources/${c.id}`} className="flex items-center gap-3 min-h-14 px-4 py-3 text-ink no-underline hover:bg-bg">
                        <span className="w-9 h-9 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0">{c.icon || <Icon name="fileText" size={18} />}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px] font-semibold break-words">{c.title}</span>
                          {c.summary && <span className="block text-[13px] text-muted truncate">{c.summary}</span>}
                        </span>
                        {c.status === 'draft' && <Chip tone="warn">Draft</Chip>}
                        <Icon name="chevronRight" size={18} className="text-muted" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          )}
          {!page.has_body && !page.url.trim() && !page.file_path && !data.children.length && <Card><EmptyState icon="info" title="Nothing here yet" body="This page doesn’t have any content yet." /></Card>}
        </div>
        {heads.length >= 3 && (
          <nav aria-label="On this page" className="hidden lg:block w-60 shrink-0 sticky top-6 max-h-[80vh] overflow-y-auto">
            <p className="text-xs font-bold tracking-[0.08em] uppercase text-muted mb-2">On this page</p>
            <ul className="flex flex-col gap-0.5 border-l border-line">
              {heads.map((h) => (
                <li key={h.id}><a href={`#${h.id}`} className="block py-1 text-[13px] leading-snug text-ink-2 no-underline hover:text-brand-ink" style={{ paddingLeft: 12 + (h.level - 1) * 10 }}>{h.text}</a></li>
              ))}
            </ul>
          </nav>
        )}
      </div>
    </div>
  );
}
