import { useMemo, useRef, useState } from 'react';
import { FILES_BUCKET, errText, supabase } from '../lib/supabase';
import { q, useAsync, useTitle } from '../lib/hooks';
import { useMe } from '../lib/session';
import type { Department } from '../lib/types';
import { DESTS, asideFile, matchDepartment, readExport, rewriteBody, type Dest, type ImportPage, type ImportSet, type LibraryRow } from '../lib/notion-import';
import { catOf } from '../lib/library';
import { Button, Card, CardHeader, Checkbox, Chip, ErrorBox, Icon, LinkButton, Notice, PageHeader, Progress, Select, Skeleton, Stat, useToast } from '../ui';
import { FormError, fmtSize } from './parts/ops-common';

const MAX_ZIP = 600 * 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;
const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv', txt: 'text/plain', rtf: 'application/rtf', zip: 'application/zip', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const NEW = 'new:';

interface Done { review: boolean; added: number; updated: number; aside: number; skipped: number; images: number; missedImages: number; departments: number; databases: number }

export default function ResourcesImport() {
  useTitle('Import to the Library');
  const { workspace, org } = useMe();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [set, setSet] = useState<ImportSet | null>(null);
  const [fileName, setFileName] = useState('');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [groupDest, setGroupDest] = useState<Record<string, Dest>>({});
  const [branchMap, setBranchMap] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [run, setRun] = useState<{ step: string; pct: number } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  // Older documents come in as drafts by default: they wait in Admin › Resources › To review, apart from what people see.
  const [toReview, setToReview] = useState(true);

  const depts = useAsync(() => q<Department[]>(supabase.from('ramp_departments').select('*').order('name')), []);

  // Pages are grouped by their top three folders and the place suggested for them; one choice moves the whole group.
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; group: string; suggested: Dest; pages: ImportPage[] }>();
    for (const p of set?.pages || []) {
      const key = `${p.group}|${p.dest}|${p.asideKind}`;
      if (!m.has(key)) m.set(key, { key, group: p.group, suggested: p.dest, pages: [] });
      m.get(key)!.pages.push(p);
    }
    return [...m.values()].sort((a, b) => a.group.localeCompare(b.group));
  }, [set]);
  const destOf = (key: string, suggested: Dest) => groupDest[key] || suggested;
  const final = useMemo(() => groups.flatMap((g) => g.pages.map((p) => ({ ...p, dest: destOf(g.key, g.suggested) }))), [groups, groupDest]); // eslint-disable-line react-hooks/exhaustive-deps
  const toLibrary = final.filter((p) => p.dest === 'library' || p.dest === 'admins');
  const toAside = final.filter((p) => p.dest === 'aside');
  const branches = useMemo(() => [...new Set(toLibrary.map((p) => p.branch).filter(Boolean))].sort(), [toLibrary]);
  const branchChoice = (b: string) => branchMap[b] ?? (matchDepartment(b, depts.data || []) || '');

  async function pick(f: File | undefined) {
    if (!f) return;
    setError(''); setDone(null); setSet(null); setGroupDest({}); setBranchMap({});
    if (!/\.zip$/i.test(f.name)) { setError('Choose the .zip file Notion gave you. In Notion: Settings › General › Export all workspace content, with Markdown & CSV.'); return; }
    if (f.size > MAX_ZIP) { setError(`${f.name} is ${fmtSize(f.size)}. Exports up to 600 MB can be read here. Export one teamspace at a time, or leave out files and images.`); return; }
    setReading(true); setFileName(f.name);
    try {
      const parsed = readExport(new Uint8Array(await f.arrayBuffer()));
      if (!parsed.pages.length) throw new Error('No pages found in that file. Export from Notion as Markdown & CSV, not PDF or HTML.');
      setSet(parsed);
    } catch (x) { setError(errText(x)); }
    setReading(false);
  }

  function saveAside() {
    const blob = new Blob([asideFile(final, org.name)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `set-aside-from-notion-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function importNow() {
    if (!set || !toLibrary.length) return;
    setError('');
    try {
      // 1. Departments: use the chosen ones, create the ones marked "Create".
      setRun({ step: 'Setting up departments', pct: 2 });
      const deptId: Record<string, string | null> = {};
      let madeDepts = 0;
      for (const b of branches) {
        const c = branchChoice(b);
        if (c.startsWith(NEW)) {
          const made = await q<Department>(supabase.from('ramp_departments').insert({ name: b.slice(0, 80) }).select('*').single());
          deptId[b] = made.id; madeDepts++;
        } else deptId[b] = c || null;
      }
      // 2. Pages already imported keep their address; new ones get one now, so links between pages can be written.
      setRun({ step: 'Checking what’s already in the Library', pct: 6 });
      const existing = await q<{ id: string; source_ref: string | null; status: 'draft' | 'published' }[]>(supabase.from('ramp_resources').select('id, source_ref, status').eq('source', set.source));
      const idByRef = new Map<string, string>();
      const statusByRef = new Map<string, 'draft' | 'published'>();
      for (const e of existing) if (e.source_ref) { idByRef.set(e.source_ref, e.id); statusByRef.set(e.source_ref, e.status); }
      const known = new Set(idByRef.keys());
      for (const p of toLibrary) if (!idByRef.has(p.ref)) idByRef.set(p.ref, crypto.randomUUID());
      // 3. Pictures and attachments, stored privately in RAMP.
      const imagePath = new Map<string, string>();
      const wanted = [...new Set(toLibrary.flatMap((p) => [...p.images, ...p.files]))];
      let missed = 0;
      for (let i = 0; i < wanted.length; i++) {
        const zipPath = wanted[i]!;
        const data = set.files.get(zipPath);
        const ext = zipPath.split('.').pop()?.toLowerCase() || '';
        const type = TYPES[ext] || 'application/octet-stream';
        if (!data || data.byteLength > MAX_FILE || !workspace?.id) { missed++; continue; }
        if (i % 5 === 0) setRun({ step: `Uploading pictures and files (${i + 1} of ${wanted.length})`, pct: 8 + Math.round((i / wanted.length) * 32) });
        const clean = (zipPath.split('/').pop() || 'file').replace(/[^\w.\-]+/g, '-').slice(-80);
        const path = `resources/${workspace.id}/library/${crypto.randomUUID()}-${clean}`;
        const up = await supabase.storage.from(FILES_BUCKET).upload(path, new Blob([data as BlobPart], { type }), { upsert: false, contentType: type });
        if (up.error) missed++; else imagePath.set(zipPath, path);
      }
      // 4. Pages, parents before their sub-pages.
      const inSet = new Set(toLibrary.map((p) => p.ref));
      const rows: LibraryRow[] = toLibrary.map((p, i) => ({
        id: idByRef.get(p.ref)!, title: p.title, category: p.category, body: rewriteBody(p, idByRef, imagePath), summary: p.summary, tags: p.tags,
        department_id: p.branch ? deptId[p.branch] ?? null : null,
        parent_id: p.parentRef && (inSet.has(p.parentRef) || known.has(p.parentRef)) ? idByRef.get(p.parentRef)! : null,
        min_level: p.dest === 'admins' ? 'admin' : 'trainee', status: toReview ? statusByRef.get(p.ref) ?? 'draft' : p.draft ? 'draft' : 'published',
        source: set.source, source_ref: p.ref, source_path: p.path.join(' › ').slice(0, 300), sort: 1000 + i,
      }));
      // Save parents before their sub-pages, so every page's parent already exists when it arrives.
      const byId = new Map(rows.map((r) => [r.id, r]));
      const depth = (r: LibraryRow) => { let d = 0, p = r.parent_id; while (p && byId.has(p) && d < 50) { d++; p = byId.get(p)!.parent_id; } return d; };
      rows.sort((a, b) => depth(a) - depth(b));
      const SIZE = 15;
      for (let i = 0; i < rows.length; i += SIZE) {
        setRun({ step: `Adding pages (${Math.min(i + SIZE, rows.length)} of ${rows.length})`, pct: 40 + Math.round((i / rows.length) * 58) });
        const { error: e } = await supabase.from('ramp_resources').upsert(rows.slice(i, i + SIZE), { onConflict: 'id' });
        if (e) throw e;
      }
      const updated = toLibrary.filter((p) => known.has(p.ref)).length;
      setDone({ review: toReview, added: rows.length - updated, updated, aside: toAside.length, skipped: final.length - rows.length - toAside.length, images: imagePath.size, missedImages: missed, departments: madeDepts, databases: toLibrary.filter((p) => p.database).length });
      setRun(null);
      toast(`${rows.length} pages are in the Library.`);
    } catch (x) {
      setRun(null);
      setError(`The import stopped: ${errText(x)} Pages added before this point are kept, and running it again won’t duplicate them.`);
    }
  }

  const header = <PageHeader back={{ to: '/admin/resources', label: 'Resources' }} eyebrow="Library" title="Import from Notion"
    subtitle="Bring a Notion workspace, or an export file RAMP prepared, into the Library in one go. You choose where each section goes before anything is added." />;

  if (depts.error && !depts.data) return <div className="flex flex-col gap-6">{header}<ErrorBox error={depts.error} onRetry={depts.reload} /></div>;
  if (!depts.data) return <div className="flex flex-col gap-6">{header}<Skeleton rows={4} /></div>;

  if (done) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card className="flex flex-col gap-5">
          <CardHeader title="Import finished" subtitle={`From ${fileName}`} />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Pages added" value={done.added} />
            <Stat label="Pages updated" value={done.updated} />
            <Stat label="Set aside" value={done.aside} />
            <Stat label="Left out" value={done.skipped} />
          </div>
          <ul className="text-[15px] text-ink-2 flex flex-col gap-1.5 list-disc pl-5">
            <li>{done.images} pictures and files came across{done.missedImages ? `; ${done.missedImages} didn’t (over 25 MB, or couldn’t be uploaded) and are marked in the page text` : ''}.</li>
            {done.databases > 0 && <li>{done.databases} Notion {done.databases === 1 ? 'database became a table page' : 'databases became table pages'}, with each entry as a sub-page.</li>}
            {done.review
              ? <li>New pages are drafts in Admin › Resources › To review. Nobody but admins sees them until you publish them; pages you had already published stay published.</li>
              : <li>Imported SOPs, policies and checklists are marked Needs review, so you can triage them in Admin › Resources.</li>}
            {done.departments > 0 && <li>{done.departments} new {done.departments === 1 ? 'department was' : 'departments were'} created.</li>}
            {!done.review && <li>Pages marked Idea or In progress in Notion arrived as drafts, which only admins see until you publish them.</li>}
            {done.aside > 0 && <li>The {done.aside} pages you set aside are not in RAMP. Save them as a file to hand to the app they belong in.</li>}
          </ul>
          <div className="flex flex-wrap gap-2">
            {done.review
              ? <LinkButton to="/admin/resources?show=queue" variant="primary" icon="folder">Review the imported pages</LinkButton>
              : <LinkButton to="/resources" variant="primary" icon="folder">Open the Library</LinkButton>}
            {done.aside > 0 && <Button icon="download" onClick={saveAside}>Save the set-aside file</Button>}
            <Button onClick={() => { setDone(null); setSet(null); }}>Import another export</Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}
      {!set && (
        <Card className="flex flex-col gap-4">
          <CardHeader title="1. Export from Notion" subtitle="In Notion, open Settings › General › Export all workspace content. Choose Markdown & CSV, include subpages, and download the .zip. To move one teamspace at a time, export a single top page the same way." />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" icon="upload" loading={reading} onClick={() => input.current?.click()}>Choose the export .zip</Button>
            {reading && <span className="text-sm text-muted" role="status">Reading {fileName}. Large exports take a minute.</span>}
          </div>
          <input ref={input} type="file" accept=".zip,application/zip" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          <Notice>The file is read on this device. Nothing is added to RAMP until you press Import on the next step.</Notice>
          <FormError error={error} />
        </Card>
      )}

      {set && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Pages found" value={set.pages.length} />
            <Stat label="Going to the Library" value={toLibrary.length} />
            <Stat label="Set aside" value={toAside.length} />
            <Stat label="Left out" value={final.length - toLibrary.length - toAside.length} />
          </div>

          <Card padded={false} className="overflow-hidden">
            <div className="p-5 pb-3"><CardHeader title="2. Where each section goes" subtitle="RAMP suggested a place from each section’s name. Library pages are SOPs, templates, checklists and guides. Set aside project notes and ideas that belong in your task app: they’re saved to a file, not added here." /></div>
            <ul>
              {groups.map((g) => {
                const d = destOf(g.key, g.suggested);
                const isOpen = open === g.key;
                return (
                  <li key={g.key} className="border-t border-line-2 px-5 py-3 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <button type="button" onClick={() => setOpen(isOpen ? null : g.key)} aria-expanded={isOpen} className="flex-1 min-w-0 basis-56 flex items-center gap-2 text-left cursor-pointer min-h-11">
                        <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={18} className="text-muted" />
                        <span className="min-w-0">
                          <span className="block font-semibold text-[15px] break-words">{g.group}</span>
                          <span className="block text-[13px] text-muted">{g.pages.length} {g.pages.length === 1 ? 'page' : 'pages'}{g.pages[0]!.dest === 'aside' ? (g.pages[0]!.asideKind === 'idea' ? ' · look like ideas' : ' · look like project notes') : ''}</span>
                        </span>
                      </button>
                      <div className="w-full sm:w-64">
                        <Select aria-label={`Where ${g.group} goes`} value={d} onChange={(e) => setGroupDest((m) => ({ ...m, [g.key]: e.target.value as Dest }))}>
                          {DESTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                      </div>
                    </div>
                    {isOpen && (
                      <ul className="pl-7 pb-1 flex flex-col gap-1">
                        {g.pages.slice(0, 60).map((p) => (
                          <li key={p.ref} className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="break-words">{p.title}</span>
                            <Chip>{catOf(p.category).one}</Chip>
                            {p.draft && <Chip tone="warn">Draft</Chip>}
                            {p.database && <Chip tone="brand">Database</Chip>}
                            {p.files.length > 0 && <Chip>{p.files.length} {p.files.length === 1 ? 'file' : 'files'}</Chip>}
                            {p.path.length > 3 && <span className="text-xs text-muted">{p.path.slice(3).join(' › ')}</span>}
                          </li>
                        ))}
                        {g.pages.length > 60 && <li className="text-sm text-muted">and {g.pages.length - 60} more</li>}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>

          {branches.length > 0 && (
            <Card className="flex flex-col gap-4">
              <CardHeader title="3. Match branches to departments" subtitle="These pages carry a Branch, Entity or Department in Notion. Match each one to a RAMP department so people can filter the Library by it." />
              <ul className="flex flex-col gap-3">
                {branches.map((b) => (
                  <li key={b} className="flex flex-wrap items-center gap-3">
                    <span className="flex-1 basis-40 font-semibold text-[15px] break-words">{b}</span>
                    <div className="w-full sm:w-72">
                      <Select aria-label={`Department for ${b}`} value={branchChoice(b)} onChange={(e) => setBranchMap((m) => ({ ...m, [b]: e.target.value }))}>
                        <option value="">No department (whole company)</option>
                        {depts.data!.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                        <option value={`${NEW}${b}`}>Create “{b}”</option>
                      </Select>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="flex flex-col gap-4">
            <CardHeader title={`${branches.length ? '4' : '3'}. Import`} subtitle={`${toLibrary.length} pages will be added to the Library${toLibrary.some((p) => p.dest === 'admins') ? `, ${toLibrary.filter((p) => p.dest === 'admins').length} of them for admins only` : ''}. Importing the same export again updates those pages instead of adding copies.`} />
            <Checkbox checked={toReview} onChange={setToReview} disabled={!!run} label="Bring them in as drafts to review"
              hint="Best for older SOPs, guides and templates. They wait in Admin › Resources › To review, where you can revise, publish, recategorize or delete them. Nobody but admins sees a draft." />
            {run ? (
              <div className="flex flex-col gap-2" role="status"><Progress value={run.pct} /><span className="text-sm text-muted">{run.step}…</span></div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" icon="upload" disabled={!toLibrary.length} onClick={importNow}>Import {toLibrary.length} pages</Button>
                {toAside.length > 0 && <Button icon="download" onClick={saveAside}>Save the {toAside.length} set-aside pages as a file</Button>}
                <Button variant="ghost" onClick={() => setSet(null)}>Choose a different file</Button>
              </div>
            )}
            <FormError error={error} />
          </Card>
        </>
      )}
    </div>
  );
}
