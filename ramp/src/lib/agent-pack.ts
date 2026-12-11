// Agent packs: a job role's published training and Library pages as plain Markdown, so an AI agent (a Claude Project,
// an office bot or a scheduled run) works from the same playbook as a person in that role. Built in the browser from
// what the signed-in admin can read; nothing is stored or sent anywhere.
import { strToU8, zipSync } from 'fflate';
import { moduleText } from '../learn/assistant';
import { catOf, readerOf, type MinLevel } from './library';
import type { Department, JobRole, Module, Resource, RoleModule } from './types';

export const PACK_FORMAT = 'ramp.agent-pack/v1';

const RANK: Record<MinLevel, number> = { trainee: 0, employee: 1, mentor: 2, lead: 3, admin: 4 };

export type PackModule = Pick<Module, 'id' | 'title' | 'track' | 'summary' | 'objectives' | 'blocks' | 'status' | 'required' | 'sort' | 'updated_at'>;
export type PackResource = Pick<Resource, 'id' | 'title' | 'category' | 'url' | 'body' | 'summary' | 'tags' | 'department_id' | 'job_role_id' | 'parent_id' | 'min_level' | 'status' | 'reviewed_at' | 'updated_at' | 'sort'>;

export interface PackInput {
  org: string;
  /** null = the company pack: what everyone on the team gets. */
  role: JobRole | null;
  modules: PackModule[];
  links: RoleModule[];
  resources: PackResource[];
  departments: Department[];
  /** Highest reading level to include. Agents get "everyone" pages unless an admin picks more. */
  upTo: MinLevel;
  now?: Date;
}

export interface Pack {
  name: string;
  modules: PackModule[];
  resources: PackResource[];
  playbook: string;
  files: Record<string, string>;
}

/** What goes into a pack: published only, the company track plus the role's track, pages up to the chosen level. */
export function packContents(i: Pick<PackInput, 'role' | 'modules' | 'links' | 'resources' | 'upTo'>) {
  const live = i.modules.filter((m) => m.status === 'published');
  const company = live.filter((m) => m.track === 'company').sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
  const roleLinks = i.role ? i.links.filter((l) => l.job_role_id === i.role!.id).sort((a, b) => a.sort - b.sort) : [];
  const roleMods = roleLinks.map((l) => live.find((m) => m.id === l.module_id)).filter((m): m is PackModule => !!m && m.track !== 'company');
  const modules = [...company, ...roleMods];

  const resources = i.resources
    .filter((r) => r.status === 'published' && RANK[r.min_level] <= RANK[i.upTo])
    .filter((r) => !r.job_role_id || (i.role && r.job_role_id === i.role.id))
    .sort((a, b) => a.category.localeCompare(b.category) || a.sort - b.sort || a.title.localeCompare(b.title));
  return { modules, resources };
}

export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'untitled';
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '');
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** Pages and readings keep their own headings, pushed below the pack's: "# Title" becomes "### Title". */
const demote = (md: string) => md.replace(/^(#{1,4})(?=\s)/gm, (h) => `##${h}`);
const deptName = (deps: Department[], id: string | null) => deps.find((d) => d.id === id)?.name || '';

function resourceMd(r: PackResource, deps: Department[], parents: Map<string, string>): string {
  const meta = [
    catOf(r.category).one,
    deptName(deps, r.department_id),
    r.parent_id && parents.get(r.parent_id) ? `Part of: ${parents.get(r.parent_id)}` : '',
    r.tags?.length ? `Topics: ${r.tags.join(', ')}` : '',
    `Readers: ${readerOf(r.min_level).short}`,
    r.reviewed_at ? `Last reviewed ${day(r.reviewed_at)}` : `Updated ${day(r.updated_at)}`,
  ].filter(Boolean).join(' · ');
  return [
    `## ${r.title}`,
    `_${meta}_`,
    r.summary ? `> ${r.summary.replace(/\n+/g, ' ')}` : '',
    demote((r.body || '').trim()),
    r.url && !r.url.startsWith('/') ? `Link: ${r.url}` : '',
  ].filter(Boolean).join('\n\n');
}

function moduleMd(m: PackModule, n: number): string {
  const body = moduleText(m, true).split('\n').slice(1).join('\n'); // drop the "MODULE:" header, the heading replaces it
  const track = m.track === 'company' ? 'Company training' : m.track === 'role' ? 'Role training' : 'Continued learning';
  return [`## ${n}. ${m.title}`, `_${track} · updated ${day(m.updated_at)}_`, demote(body.trim())].filter(Boolean).join('\n\n');
}

export function buildAgentPack(i: PackInput): Pack {
  const { modules, resources } = packContents(i);
  const now = (i.now || new Date()).toISOString();
  const who = i.role ? i.role.title : 'Everyone on the team';
  const name = `${slug(i.org)}-${i.role ? slug(i.role.title) : 'company'}-agent-pack`;
  const parents = new Map(i.resources.map((r) => [r.id, r.title]));

  const intro = [
    `# ${i.org} playbook: ${who}`,
    `_From RAMP on ${day(now)}. ${plural(modules.length, 'training module')} and ${plural(resources.length, 'Library page')}, readers up to “${readerOf(i.upTo).short}”._`,
    [
      `This is the same material a person in this role learns in RAMP, ${i.org}'s training and resource space.`,
      'The Library pages are how the work is done here: follow them. The training modules explain the reasons and show examples.',
      'If a page is missing, out of date or conflicts with what you are asked to do, say so and ask rather than guess.',
      'This copy does not update itself. Ask an admin for a fresh pack after RAMP changes.',
    ].join(' '),
    i.role?.description ? `**About the role:** ${i.role.description}` : '',
  ].filter(Boolean).join('\n\n');

  const toc = [
    '## Contents',
    resources.length ? '**Library**' : '',
    ...resources.map((r) => `- ${catOf(r.category).one}: ${r.title}`),
    modules.length ? '**Training**' : '',
    ...modules.map((m, n) => `${n + 1}. ${m.title}`),
  ].filter(Boolean).join('\n');

  const playbook = [
    intro,
    toc,
    resources.length ? '# Library' : '',
    ...resources.map((r) => resourceMd(r, i.departments, parents)),
    modules.length ? '# Training' : '',
    ...modules.map((m, n) => moduleMd(m, n + 1)),
  ].filter(Boolean).join('\n\n---\n\n') + '\n';

  const files: Record<string, string> = {
    'README.md': [
      `# ${who}: agent pack from RAMP`,
      `Made ${day(now)} for ${i.org}.`,
      '## What is inside',
      '- `playbook.md`: everything in one file. Use this one if you only use one.',
      '- `library/`: each Library page on its own.',
      '- `training/`: each training module on its own, in order.',
      '- `manifest.json`: what is in this pack and when each item last changed, to spot an old pack.',
      '## Using it',
      '- **Claude Project:** add `playbook.md` (or the folders) to the project’s knowledge.',
      '- **MKC office:** paste `playbook.md` into the bot’s Playbook on its profile.',
      '- **Scheduled run or other agent:** attach `playbook.md` to its instructions.',
      'Download a fresh pack from RAMP › Admin › Roles and departments › Agent packs whenever the Library or training changes.',
    ].join('\n\n') + '\n',
    'playbook.md': playbook,
    'manifest.json': JSON.stringify({
      format: PACK_FORMAT,
      org: i.org,
      role: i.role ? { id: i.role.id, title: i.role.title } : null,
      readers_up_to: i.upTo,
      generated_at: now,
      resources: resources.map((r) => ({ id: r.id, title: r.title, category: r.category, min_level: r.min_level, updated_at: r.updated_at, reviewed_at: r.reviewed_at })),
      modules: modules.map((m) => ({ id: m.id, title: m.title, track: m.track, updated_at: m.updated_at })),
    }, null, 2) + '\n',
  };
  const used = new Set<string>();
  const unique = (p: string) => { let q = p, n = 2; while (used.has(q)) q = p.replace(/\.md$/, `-${n++}.md`); used.add(q); return q; };
  for (const r of resources) files[unique(`library/${r.category}/${slug(r.title)}.md`)] = resourceMd(r, i.departments, parents) + '\n';
  modules.forEach((m, n) => { files[unique(`training/${String(n + 1).padStart(2, '0')}-${slug(m.title)}.md`)] = moduleMd(m, n + 1) + '\n'; });

  return { name, modules, resources, playbook, files };
}

export function zipPack(p: Pack): Uint8Array {
  const tree: Record<string, Uint8Array> = {};
  for (const [path, text] of Object.entries(p.files)) tree[`${p.name}/${path}`] = strToU8(text);
  return zipSync(tree, { level: 6 });
}
