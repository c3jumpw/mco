import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FILES_BUCKET, errText, openFile, supabase } from '../lib/supabase';
import { q, useAsync, useTitle } from '../lib/hooks';
import { useMe } from '../lib/session';
import { RESOURCE_LIST_COLS, type Department, type JobRole, type Resource } from '../lib/types';
import { CATS, READERS, readerOf, reviewState, type MinLevel } from '../lib/library';
import { Button, Card, Checkbox, Chip, EmptyState, ErrorBox, Field, Icon, IconButton, Input, LinkButton, PageHeader, Pills, SearchInput, Select, Sheet, Skeleton, Textarea, useConfirm, useToast } from '../ui';
import { ADMIN_BACK, FormError, cleanFileName, fmtSize, focusInvalid, groupOf } from './parts/ops-common';

type Category = Resource['category'];
const CATEGORIES: { value: Category; label: string }[] = CATS.map((c) => ({ value: c.value, label: c.one }));
const CAT_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.value, c.label])) as Record<Category, string>;
const MAX_BYTES = 25 * 1024 * 1024;

type Only = 'all' | 'queue' | 'draft' | 'review' | 'limited' | 'imported';
/** Imported pages still waiting as drafts: the review queue for older documents. */
const inQueue = (r: Pick<Resource, 'source' | 'status'>) => r.source !== 'manual' && r.status === 'draft';
const SELECTABLE: Only[] = ['queue', 'draft', 'review', 'imported'];

const ordered = (list: Resource[]) => [...list].sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));

export default function ResourcesAdmin() {
  useTitle('Resources');
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [cat, setCat] = useState<Category | 'all'>('all');
  const [editing, setEditing] = useState<Resource | 'new' | null>(null);
  const [find, setFind] = useState('');
  const [params, setParams] = useSearchParams();
  const [only, setOnly] = useState<Only>(params.get('show') === 'queue' ? 'queue' : 'all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [said, setSaid] = useState('');
  const closeEdit = useCallback(() => setEditing(null), []);

  const res = useAsync(async () => {
    // The list loads without each page's text (a library can hold hundreds of long pages); editing loads the one page.
    const [rows, roles, departments] = await Promise.all([
      q<Omit<Resource, 'body'>[]>(supabase.from('ramp_resources').select(RESOURCE_LIST_COLS).order('sort').order('created_at')),
      q<JobRole[]>(supabase.from('ramp_job_roles').select('*').order('title')),
      q<Department[]>(supabase.from('ramp_departments').select('*').order('name')),
    ]);
    return { items: ordered(rows.map((r) => ({ ...r, body: '' }))), roles, departments };
  }, []);
  const { data, setData, reload } = res;
  const items = data?.items || [];
  const term = find.trim().toLowerCase();
  const shown = items.filter((r) => (cat === 'all' || r.category === cat)
    && (!term || r.title.toLowerCase().includes(term) || r.tags.some((t) => t.toLowerCase().includes(term)))
    && (only === 'all' || (only === 'queue' ? inQueue(r) : only === 'draft' ? r.status === 'draft' : only === 'review' ? reviewState(r) !== 'ok' : only === 'imported' ? r.source !== 'manual' : r.min_level !== 'trainee' || !!r.job_role_id)));
  const reordering = !term && only === 'all';
  const selecting = SELECTABLE.includes(only);
  const pickedShown = shown.filter((r) => picked.has(r.id));
  const togglePick = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  useEffect(() => { setPicked(new Set()); }, [only, cat, find]);

  // Bulk actions on the ticked pages: publish, mark reviewed, change category or delete.
  async function bulk(kind: 'publish' | 'reviewed' | 'category' | 'delete', category?: Category) {
    if (!data || !pickedShown.length) return;
    const n = pickedShown.length;
    const ids = pickedShown.map((r) => r.id);
    if (kind === 'delete') {
      const ok = await confirm({
        title: `Delete ${n} ${n === 1 ? 'page' : 'pages'}?`,
        body: 'They’re removed for everyone, with any files attached to them. Sub-pages of a deleted page move to the top level. This can’t be undone.',
        action: `Delete ${n} ${n === 1 ? 'page' : 'pages'}`, danger: true,
      });
      if (!ok) return;
    }
    setBulkBusy(true);
    const now = new Date().toISOString();
    const patch = kind === 'publish' ? { status: 'published' as const, reviewed_at: now }
      : kind === 'reviewed' ? { reviewed_at: now }
        : kind === 'category' ? { category: category! } : null;
    const { error } = patch
      ? await supabase.from('ramp_resources').update(patch).in('id', ids)
      : await supabase.from('ramp_resources').delete().in('id', ids);
    setBulkBusy(false);
    if (error) { toast(errText(error), 'bad'); reload(); return; }
    if (kind === 'delete') {
      const files = pickedShown.map((r) => r.file_path).filter((f): f is string => !!f);
      if (files.length) supabase.storage.from(FILES_BUCKET).remove(files).then(() => {});
      setData({ ...data, items: data.items.filter((x) => !picked.has(x.id)).map((x) => (x.parent_id && picked.has(x.parent_id) ? { ...x, parent_id: null } : x)) });
    } else {
      setData({ ...data, items: data.items.map((x) => (picked.has(x.id) ? { ...x, ...patch } : x)) });
    }
    setPicked(new Set());
    const what = kind === 'publish' ? 'published' : kind === 'reviewed' ? 'marked reviewed' : kind === 'category' ? `moved to ${CAT_LABEL[category!]}` : 'deleted';
    toast(`${n} ${n === 1 ? 'page' : 'pages'} ${what}.`);
  }

  async function openEdit(r: Resource) {
    try { setEditing(await q<Resource>(supabase.from('ramp_resources').select('*').eq('id', r.id).single())); } catch (e) { toast(errText(e), 'bad'); }
  }
  // /admin/resources?edit=<id> opens that page for editing (the Edit button on a Library page).
  const editId = params.get('edit');
  useEffect(() => {
    if (!editId || !data) return;
    const r = data.items.find((x) => x.id === editId);
    if (r) openEdit(r);
    setParams({}, { replace: true });
  }, [editId, !!data]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    items.forEach((r) => { c[r.category] = (c[r.category] || 0) + 1; });
    return c;
  }, [items]);

  // Swap with the nearest visible neighbour, then renumber everything in steps of 10. Only changed rows are saved.
  async function move(r: Resource, dir: -1 | 1) {
    if (!data) return;
    const vi = shown.findIndex((x) => x.id === r.id);
    const other = shown[vi + dir];
    if (!other) return;
    const before = data.items;
    const list = [...before];
    const a = list.findIndex((x) => x.id === r.id), b = list.findIndex((x) => x.id === other.id);
    [list[a], list[b]] = [list[b]!, list[a]!];
    const next = list.map((x, i) => ({ ...x, sort: (i + 1) * 10 }));
    const changed = next.filter((x) => before.find((y) => y.id === x.id)?.sort !== x.sort);
    setData({ ...data, items: next });
    setSaid(`${r.title} moved ${dir < 0 ? 'up' : 'down'}, now ${vi + dir + 1} of ${shown.length}.`);
    const results = await Promise.all(changed.map((x) => supabase.from('ramp_resources').update({ sort: x.sort }).eq('id', x.id)));
    const err = results.find((x) => x.error)?.error;
    if (err) {
      setData((p) => ({ roles: p?.roles || [], departments: p?.departments || [], items: before }));
      toast(`Couldn’t save the new order. ${errText(err)}`, 'bad');
      reload();
    }
  }

  async function remove(r: Resource) {
    const ok = await confirm({
      title: `Delete “${r.title}”?`,
      body: r.file_path ? 'The resource and its file are removed for everyone. This can’t be undone.' : 'It’s removed for everyone. This can’t be undone.',
      action: 'Delete resource', danger: true,
    });
    if (!ok || !data) return false;
    const before = data.items;
    setData({ ...data, items: before.filter((x) => x.id !== r.id) });
    const { error } = await supabase.from('ramp_resources').delete().eq('id', r.id);
    if (error) {
      setData((p) => ({ roles: p?.roles || [], departments: p?.departments || [], items: before }));
      toast(errText(error), 'bad');
      return false;
    }
    if (r.file_path) supabase.storage.from(FILES_BUCKET).remove([r.file_path]).then(() => {});
    toast('Resource deleted.');
    return true;
  }

  const onSaved = useCallback((r: Resource, isNew: boolean) => {
    setData((p) => {
      const list = p?.items || [];
      const row = { ...r, body: '' };
      return { roles: p?.roles || [], departments: p?.departments || [], items: ordered(isNew ? [...list, row] : list.map((x) => (x.id === r.id ? row : x))) };
    });
  }, [setData]);

  const roleTitle = (id: string | null) => data?.roles.find((x) => x.id === id)?.title;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={ADMIN_BACK} eyebrow={groupOf('/admin/resources')} title="Resources"
        subtitle="The library everyone finds in Resources: policies, SOPs, checklists, templates, prompts and tools. Use the arrows to set the order."
        actions={<>
          <LinkButton to="/admin/resources/import" icon="upload">Import from Notion</LinkButton>
          <Button variant="primary" icon="plus" onClick={() => setEditing('new')} disabled={!data}>Add a resource</Button>
        </>} />

      {res.error && !data ? <ErrorBox error={res.error} onRetry={reload} />
        : !data ? <Skeleton rows={5} />
          : items.length === 0 ? (
            <Card>
              <EmptyState icon="folder" title="No resources yet" body="Add your handbook, SOPs and the tools people use, as a link, a file or a page of text."
                action={<div className="flex flex-wrap justify-center gap-2"><Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add a resource</Button><LinkButton to="/admin/resources/import" icon="upload">Import from Notion</LinkButton></div>} />
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-center">
                <SearchInput value={find} onChange={setFind} placeholder="Find by title or topic…" label="Find a resource" />
                <Select aria-label="Show" value={only} onChange={(e) => setOnly(e.target.value as typeof only)} className="sm:w-56">
                  <option value="all">Everything</option>
                  <option value="queue">To review: imported drafts ({items.filter(inQueue).length})</option>
                  <option value="draft">Drafts ({items.filter((r) => r.status === 'draft').length})</option>
                  <option value="review">Needs review ({items.filter((r) => reviewState(r) !== 'ok').length})</option>
                  <option value="limited">Limited access ({items.filter((r) => r.min_level !== 'trainee' || !!r.job_role_id).length})</option>
                  <option value="imported">Imported ({items.filter((r) => r.source !== 'manual').length})</option>
                </Select>
              </div>
              {only === 'queue' && (
                <p className="text-[15px] text-ink-2">Pages you imported as drafts wait here. Only owners and admins can see them, so new people never do until you publish. Open one to revise it, or tick several to publish, recategorize or delete them together.</p>
              )}
              {selecting && shown.length > 0 && (
                <Card className="flex flex-wrap items-center gap-2">
                  <Checkbox checked={pickedShown.length === shown.length} onChange={(v) => setPicked(v ? new Set(shown.map((r) => r.id)) : new Set())}
                    label={pickedShown.length ? `${pickedShown.length} selected` : `Select all ${shown.length}`} />
                  <span className="flex-1" />
                  <Button size="sm" variant="primary" icon="check" disabled={!pickedShown.length} loading={bulkBusy} onClick={() => bulk('publish')}>Publish</Button>
                  <Button size="sm" icon="clock" disabled={!pickedShown.length || bulkBusy} onClick={() => bulk('reviewed')}>Mark reviewed</Button>
                  <div className="w-full sm:w-48">
                    <Select aria-label="Move the selected pages to a category" value="" disabled={!pickedShown.length || bulkBusy}
                      onChange={(e) => { if (e.target.value) bulk('category', e.target.value as Category); }}>
                      <option value="">Move to category…</option>
                      {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </Select>
                  </div>
                  <Button size="sm" variant="danger" icon="trash" disabled={!pickedShown.length || bulkBusy} onClick={() => bulk('delete')}>Delete</Button>
                </Card>
              )}
              <Pills label="Category" size="sm" value={cat} onChange={setCat}
                options={[{ value: 'all', label: `All (${items.length})` }, ...CATEGORIES.filter((c) => counts[c.value]).map((c) => ({ value: c.value, label: `${c.label} (${counts[c.value]})` }))]} />
              <Card padded={false} className="overflow-hidden">
                {shown.length === 0 ? (
                  <EmptyState icon="folder" title="Nothing matches" action={<Button onClick={() => { setCat('all'); setFind(''); setOnly('all'); }}>Show all</Button>} />
                ) : (
                  <ol>
                    {shown.map((r, i) => (
                      <li key={r.id} className="flex items-center gap-1 sm:gap-2 pl-1 sm:pl-2 pr-3 py-2 border-t border-line-2 first:border-t-0">
                        {selecting && (
                          <label className="shrink-0 w-11 h-11 flex items-center justify-center cursor-pointer">
                            <input type="checkbox" checked={picked.has(r.id)} onChange={() => togglePick(r.id)} aria-label={`Select ${r.title}`} className="w-5 h-5 accent-[var(--brand,#4338CA)]" />
                          </label>
                        )}
                        <div className={selecting ? 'hidden' : 'flex flex-col sm:flex-row shrink-0'}>
                          <IconButton icon="chevronUp" label={`Move ${r.title} up`} disabled={i === 0 || !reordering} onClick={() => move(r, -1)} />
                          <IconButton icon="chevronDown" label={`Move ${r.title} down`} disabled={i === shown.length - 1 || !reordering} onClick={() => move(r, 1)} />
                        </div>
                        <button type="button" onClick={() => openEdit(r)} className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer rounded-xl px-2 py-2 hover:bg-[#FAFBFC] min-h-14">
                          <span className="w-10 h-10 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0">
                            {r.icon || <Icon name={r.file_path ? 'file' : r.url ? 'link' : 'fileText'} size={19} />}
                          </span>
                          <span className="min-w-0 flex-1 flex flex-col gap-1">
                            <span className="font-semibold text-[15px] break-words">{r.title}</span>
                            <span className="flex flex-wrap gap-1.5">
                              <Chip tone="neutral">{CAT_LABEL[r.category]}</Chip>
                              {r.required && <Chip tone="warn">Required</Chip>}
                              <Chip tone={r.job_role_id ? 'brand' : 'neutral'}>{r.job_role_id ? roleTitle(r.job_role_id) || 'One role' : 'Everyone'}</Chip>
                              {r.guest_visible && <Chip tone="neutral" icon="eye">Guests</Chip>}
                              {r.status === 'draft' && <Chip tone="warn">Draft</Chip>}
                              {r.min_level !== 'trainee' && <Chip tone="dark" icon="lock">{readerOf(r.min_level).short}</Chip>}
                              {r.department_id && <Chip>{data?.departments.find((d) => d.id === r.department_id)?.name || 'Department'}</Chip>}
                              {reviewState(r) !== 'ok' && <Chip tone="warn" icon="clock">Needs review</Chip>}
                              {r.source !== 'manual' && r.source_path && <span className="text-xs text-muted break-words">From {r.source_path}</span>}
                            </span>
                          </span>
                          <Icon name="pen" size={18} className="text-muted shrink-0" />
                          <span className="sr-only">Edit</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>
              <p className="sr-only" aria-live="polite">{said}</p>
            </>
          )}

      <EditSheet item={editing} roles={data?.roles || []} departments={data?.departments || []} nextSort={(items.at(-1)?.sort ?? 0) + 10} onClose={closeEdit} onSaved={onSaved} onDelete={remove} />
      {dialog}
    </div>
  );
}

// ───────────────────────── add / edit ─────────────────────────

function EditSheet(props: { item: Resource | 'new' | null; roles: JobRole[]; departments: Department[]; nextSort: number; onClose: () => void; onSaved: (r: Resource, isNew: boolean) => void; onDelete: (r: Resource) => Promise<boolean> }) {
  if (!props.item) return null;
  return <EditBody key={props.item === 'new' ? 'new' : props.item.id} {...props} item={props.item} />;
}

function EditBody({ item, roles, departments, nextSort, onClose, onSaved, onDelete }: { item: Resource | 'new'; roles: JobRole[]; departments: Department[]; nextSort: number; onClose: () => void; onSaved: (r: Resource, isNew: boolean) => void; onDelete: (r: Resource) => Promise<boolean> }) {
  const { workspace } = useMe();
  const toast = useToast();
  const cur = item === 'new' ? null : item;
  const [title, setTitle] = useState(cur?.title || '');
  const [category, setCategory] = useState<Category>(cur?.category || 'guide');
  const [url, setUrl] = useState(cur?.url || '');
  const [body, setBody] = useState(cur?.body || '');
  const [role, setRole] = useState(cur?.job_role_id || '');
  const [required, setRequired] = useState(cur?.required || false);
  const [guest, setGuest] = useState(cur?.guest_visible || false);
  const [summary, setSummary] = useState(cur?.summary || '');
  const [tags, setTags] = useState((cur?.tags || []).join(', '));
  const [dept, setDept] = useState(cur?.department_id || '');
  const [minLevel, setMinLevel] = useState<MinLevel>(cur?.min_level || 'trainee');
  const [draft, setDraft] = useState(cur?.status === 'draft');
  const [reviewed, setReviewed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [dropFile, setDropFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [titleErr, setTitleErr] = useState('');
  const [urlErr, setUrlErr] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const keptPath = dropFile ? null : cur?.file_path || null;

  function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > MAX_BYTES) { setError(`${f.name} is ${fmtSize(f.size)}. Files can be up to 25 MB.`); return; }
    setError('');
    setFile(f);
  }

  async function save(e?: FormEvent) {
    e?.preventDefault();
    setError('');
    let link = url.trim();
    // Links starting with "/" are pages inside RAMP, like /guide.
    const internal = link.startsWith('/');
    if (link && !internal && !/^https?:\/\//i.test(link)) link = `https://${link}`;
    const tErr = title.trim() ? '' : 'Give it a title.';
    const uErr = link && !internal && !/^https?:\/\/[^\s.]+\.[^\s]+$/i.test(link) ? 'Enter a full web address, like https://example.com/handbook, or a RAMP page like /guide.' : '';
    setTitleErr(tErr);
    setUrlErr(uErr);
    if (tErr || uErr) { focusInvalid('ops-resource-form'); return; }
    if (!link && !file && !keptPath && !body.trim()) { setError('Add a link, a file or some text, so there’s something to open.'); return; }

    setBusy(true);
    let uploaded: string | null = null;
    try {
      if (file) {
        const clean = file.name.replace(/[^\w.\-]+/g, '-').slice(-80) || 'file';
        // Resource files live under the workspace's own folder (older databases: the shared resources folder).
        uploaded = workspace?.id ? `resources/${workspace.id}/${crypto.randomUUID()}-${clean}` : `resources/${crypto.randomUUID()}-${clean}`;
        const { error: upErr } = await supabase.storage.from(FILES_BUCKET).upload(uploaded, file, { upsert: false, contentType: file.type || undefined });
        if (upErr) { uploaded = null; throw upErr; }
      }
      const row = {
        title: title.trim(), category, url: link, body: body.trim(), file_path: uploaded || keptPath,
        job_role_id: role || null, required, guest_visible: guest,
        summary: summary.trim(), department_id: dept || null, min_level: minLevel, status: draft ? 'draft' as const : 'published' as const,
        tags: [...new Set(tags.split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 12),
        ...(reviewed || !cur ? { reviewed_at: new Date().toISOString() } : {}),
      };
      const r = cur
        ? await supabase.from('ramp_resources').update(row).eq('id', cur.id).select('*').single()
        : await supabase.from('ramp_resources').insert({ ...row, sort: nextSort }).select('*').single();
      if (r.error) throw r.error;
      // The old file is no longer used once it's replaced or removed.
      if (cur?.file_path && cur.file_path !== row.file_path) supabase.storage.from(FILES_BUCKET).remove([cur.file_path]).then(() => {});
      onSaved(r.data as Resource, !cur);
      toast(cur ? 'Resource saved.' : 'Resource added.');
      onClose();
    } catch (x) {
      if (uploaded) supabase.storage.from(FILES_BUCKET).remove([uploaded]).then(() => {});
      setError(errText(x));
      setBusy(false);
    }
  }

  async function del() {
    if (!cur) return;
    if (await onDelete(cur)) onClose();
  }

  async function preview() {
    if (!cur?.file_path) return;
    try { await openFile(cur.file_path); } catch (x) { toast(errText(x), 'bad'); }
  }

  const fileName = file ? file.name : keptPath ? cleanFileName(keptPath.split('/').pop() || '') : '';

  return (
    <Sheet open onClose={onClose} title={cur ? 'Edit resource' : 'Add a resource'} wide
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form="ops-resource-form" loading={busy}>{cur ? 'Save changes' : 'Add resource'}</Button>
      </>}>
      <form id="ops-resource-form" onSubmit={save} className="flex flex-col gap-4" noValidate>
        <Field label="Title" required error={titleErr}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Employee handbook" aria-invalid={!!titleErr} />
        </Field>
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-ink-2">Category</span>
          <Pills options={CATEGORIES} value={category} onChange={setCategory} label="Category" size="sm" />
        </div>

        <Field label="Short description" hint="One line under the title, so people know what it’s for before they open it.">
          <Input value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={400} placeholder="How we open, run and close a client meeting" />
        </Field>

        <Field label="Link" error={urlErr} hint="A page, document or tool people should open. Leave empty to use a file or text instead.">
          <Input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-invalid={!!urlErr} />
        </Field>

        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-ink-2">File</span>
          {fileName ? (
            <div className="flex flex-col gap-2 rounded-xl border border-line px-3 py-2.5">
              <div className="flex items-start gap-2 min-w-0">
                <Icon name="paperclip" size={18} className="text-brand-ink mt-0.5" />
                <span className="min-w-0 flex-1 text-[15px] break-all">
                  {fileName}
                  {file && <span className="block text-muted text-sm break-normal">{fmtSize(file.size)} · uploads when you save</span>}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {!file && keptPath && <Button size="sm" icon="eye" onClick={preview}>Open</Button>}
                <Button size="sm" icon="upload" onClick={() => fileInput.current?.click()}>Replace</Button>
                <Button size="sm" variant="ghost" onClick={() => { if (file) setFile(null); else setDropFile(true); }}>Remove file</Button>
              </div>
            </div>
          ) : (
            <Button icon="upload" className="self-start" onClick={() => fileInput.current?.click()}>Choose a file</Button>
          )}
          <input ref={fileInput} type="file" className="sr-only" tabIndex={-1} aria-hidden="true"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          <span className="text-xs text-muted">PDF, document, image or slides, up to 25 MB. Files open through a private, short-lived link.</span>
        </div>

        <Field label="Page text" hint="The page people read. Start a line with # for a heading, - for a bullet, 1. for a step and - [ ] for a checklist item. **Bold**, [link text](https://…) and tables with | also work.">
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={12} className="font-mono text-sm" />
        </Field>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Department" hint="People can filter the library by it.">
            <Select value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">Whole company</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Topics" hint="Separate with commas.">
            <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Sales, Client onboarding" />
          </Field>
        </div>

        <Field label="Who can read it" hint="Enforced by the database: people below this level can’t open or search it.">
          <Select value={minLevel} onChange={(e) => setMinLevel(e.target.value as MinLevel)}>
            {READERS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
        </Field>

        <Field label="Job role">
          <Select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">Everyone</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.title} only</option>)}
          </Select>
        </Field>
        <div className="flex flex-col rounded-xl border border-line px-3">
          <Checkbox checked={required} onChange={setRequired} label="Required reading" hint="Highlighted for the people it’s for." />
          <div className="border-t border-line-2" />
          <Checkbox checked={guest} onChange={setGuest} label="Guests can see it" hint="Contractors and candidates with guest access." />
          <div className="border-t border-line-2" />
          <Checkbox checked={draft} onChange={setDraft} label="Draft" hint="Only admins see it until you untick this." />
          {cur && <>
            <div className="border-t border-line-2" />
            <Checkbox checked={reviewed} onChange={setReviewed} label="I’ve reviewed this: it’s still how we do it"
              hint={cur.reviewed_at ? `Last reviewed ${new Date(cur.reviewed_at).toLocaleDateString()}.` : 'Not reviewed yet.'} />
          </>}
        </div>
        <FormError error={error} />
        {cur && (
          <div className="border-t border-line pt-4 mt-1 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">Remove it for everyone, along with its file.</p>
            <Button variant="danger" size="sm" icon="trash" onClick={del}>Delete resource</Button>
          </div>
        )}
      </form>
    </Sheet>
  );
}

