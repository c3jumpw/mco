// Reads a Notion export (Settings › Export all workspace content › Markdown & CSV) in the browser and turns it into
// Library pages. Nothing here talks to the database: it only parses, sorts and rewrites, so it can be tested alone.
import { unzipSync, strFromU8 } from 'fflate';
import type { Cat, MinLevel } from './library';

export type Dest = 'library' | 'admins' | 'aside' | 'skip';
export const DESTS: { value: Dest; label: string }[] = [
  { value: 'library', label: 'Library: everyone' },
  { value: 'admins', label: 'Library: admins only' },
  { value: 'aside', label: 'Set aside for another app' },
  { value: 'skip', label: 'Leave out' },
];

export interface ImportPage {
  ref: string;              // the page's id in Notion (32 hex), or a hash of its path
  path: string[];           // folders above it, ids removed
  file: string;             // where it sits in the zip
  title: string;
  body: string;
  props: Record<string, string>;
  category: Cat;
  summary: string;
  tags: string[];
  branch: string;           // the page's Branch / Entity / Department value, if any
  draft: boolean;
  parentRef: string | null;
  images: string[];         // zip paths of pictures the page shows
  dest: Dest;
  asideKind: 'idea' | 'note';
  group: string;
}
export interface ImportSet { pages: ImportPage[]; files: Map<string, Uint8Array>; skippedFiles: number }

const ID = /[\s_-]([0-9a-f]{32})$/i;
const stripId = (name: string) => name.replace(ID, '').trim();
const idOf = (name: string) => ID.exec(name)?.[1]?.toLowerCase() || null;
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
function hash(s: string) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return `p${h.toString(16)}${s.length.toString(16)}`; }
const norm = (p: string) => { const out: string[] = []; for (const seg of p.split('/')) { if (seg === '..') out.pop(); else if (seg && seg !== '.') out.push(seg); } return out.join('/'); };

/** Unzip, including the zips Notion nests inside a large export. */
export function unzipAll(bytes: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (b: Uint8Array, depth: number) => {
    const entries = unzipSync(b);
    for (const [name, data] of Object.entries(entries)) {
      if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
      if (/\.zip$/i.test(name) && depth < 2) walk(data, depth + 1);
      else out.set(name, data);
    }
  };
  walk(bytes, 0);
  return out;
}

const TYPE_KEYS = ['resource type', 'type', 'category', 'kind'];
const SUMMARY_KEYS = ['short description', 'description', 'summary', 'overview'];
const TAG_KEYS = ['sub-category(ies)', 'sub-category', 'sub-categories', 'tags', 'tag', 'sub-branch', 'use', 'topic', 'topics'];
const BRANCH_KEYS = ['branch', 'entity', 'department', 'team', 'division'];
const STATUS_KEYS = ['status', 'stage'];

function catFrom(value: string, title: string): Cat {
  const v = `${value}`.toLowerCase();
  const pick = (s: string): Cat | null =>
    /\bsop\b|procedure|process/.test(s) ? 'sop' : /checklist/.test(s) ? 'checklist' : /prompt/.test(s) ? 'prompt' : /template/.test(s) ? 'template'
      : /polic/.test(s) ? 'policy' : /tool|resource/.test(s) ? 'tool' : /guide|how.?to|overview|manual/.test(s) ? 'guide' : null;
  return pick(v) || pick(title.toLowerCase()) || 'guide';
}

/** Where a page most likely belongs, from the folders it sits in. Admins can change any of it before importing. */
export function suggest(path: string[], title: string): { dest: Dest; asideKind: 'idea' | 'note' } {
  const folders = path.join(' / ').toLowerCase();
  const all = `${folders} / ${title.toLowerCase()}`;
  const library = /sop|resource|template|checklist|polic|handbook|guide|training|curriculum|prompt|director|playbook/.test(folders);
  const personal = /personal|private/.test(path.slice(0, 2).join(' ').toLowerCase());
  if (/lightbulb|light bulb|\bideas?\b|brainstorm/.test(folders) || (!library && /lightbulb|💡/.test(all))) return { dest: 'aside', asideKind: 'idea' };
  if (!library && /project|meeting|calendar|content strateg|client|prospect|sprint|report|\blogs?\b|archive|unsorted/.test(folders)) return { dest: 'aside', asideKind: 'note' };
  if (personal) return { dest: library ? 'admins' : 'skip', asideKind: 'note' };
  if (/super admin|admin only|restricted|executive|accounting|payroll|hiring|\bhr\b/.test(all)) return { dest: 'admins', asideKind: 'note' };
  return { dest: 'library', asideKind: 'note' };
}

function parseMd(raw: string, fallbackTitle: string) {
  const lines = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  let title = fallbackTitle;
  if (/^#\s+/.test(lines[i] || '')) { title = lines[i]!.replace(/^#\s+/, '').replace(/[*_`]/g, '').trim() || fallbackTitle; i++; }
  while (i < lines.length && !lines[i]!.trim()) i++;
  // Database pages start with their properties, one "Name: value" per line.
  const props: Record<string, string> = {};
  let j = i;
  const found: [string, string][] = [];
  while (j < lines.length) {
    const m = /^([A-Za-z][\w ()/&'’.-]{0,40}):\s?(.*)$/.exec(lines[j]!);
    if (!m || /^https?$/i.test(m[1]!)) break;
    found.push([m[1]!.trim(), m[2]!.trim()]);
    j++;
  }
  const known = found.some(([key]) => [...TYPE_KEYS, ...SUMMARY_KEYS, ...TAG_KEYS, ...BRANCH_KEYS, ...STATUS_KEYS, 'last edited time', 'last edited by', 'created', 'name'].includes(key.toLowerCase()));
  if (found.length && (known || found.length >= 3) && (j >= lines.length || !lines[j]!.trim())) {
    for (const [key, v] of found) props[key.toLowerCase()] = v;
    i = j;
  }
  return { title: title.slice(0, 160), props, body: lines.slice(i).join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

const first = (props: Record<string, string>, keys: string[]) => { for (const key of keys) if (props[key]) return props[key]!; return ''; };

export function readExport(zip: Uint8Array): ImportSet {
  const files = unzipAll(zip);
  const pages: ImportPage[] = [];
  const byFile = new Map<string, ImportPage>();
  let skippedFiles = 0;
  for (const [name, data] of files) {
    if (!/\.md$/i.test(name)) { if (/\.(csv|html)$/i.test(name)) skippedFiles++; continue; }
    const segs = name.split('/');
    const base = segs.pop()!.replace(/\.md$/i, '');
    // Notion wraps everything in an "Export-…" folder; it isn't part of the page's place in the workspace.
    const folders = segs.filter((s, n) => !(n === 0 && /^export[-_ ]/i.test(s)));
    const parsed = parseMd(strFromU8(data), stripId(base) || 'Untitled');
    if (!parsed.body && !Object.keys(parsed.props).length) continue; // an empty database or section page
    const path = folders.map(stripId);
    const s = suggest(path, parsed.title);
    const tags = TAG_KEYS.flatMap((key) => (parsed.props[key] || '').split(',')).map((t) => t.trim()).filter((t) => t && t.length <= 40);
    const status = first(parsed.props, STATUS_KEYS).toLowerCase();
    const images: string[] = [];
    const dir = segs.join('/');
    for (const m of parsed.body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^https?:/i.test(m[1]!)) continue;
      const target = norm(`${dir}/${decode(m[1]!)}`);
      if (files.has(target)) images.push(target);
    }
    const page: ImportPage = {
      ref: idOf(base) || hash(name), path, file: name, title: parsed.title, body: parsed.body, props: parsed.props,
      category: catFrom(first(parsed.props, TYPE_KEYS), parsed.title), summary: first(parsed.props, SUMMARY_KEYS).slice(0, 400),
      tags: [...new Set(tags)].slice(0, 12), branch: first(parsed.props, BRANCH_KEYS).split(',')[0]!.trim(),
      draft: /idea|draft|in[- ]?progress|wip|not started/.test(status), parentRef: null, images,
      dest: s.dest, asideKind: s.asideKind, group: path.slice(0, 3).join(' › ') || 'Top level',
    };
    pages.push(page);
    byFile.set(name.replace(/\.md$/i, ''), page);
  }
  // A page's sub-pages sit in a folder named after it, next to its .md file.
  for (const p of pages) {
    const dir = p.file.split('/').slice(0, -1).join('/');
    const parent = dir ? byFile.get(dir) : undefined;
    if (parent && parent !== p) p.parentRef = parent.ref;
  }
  pages.sort((a, b) => a.path.length - b.path.length || a.file.localeCompare(b.file));
  return { pages, files, skippedFiles };
}

/** Point links between imported pages at their new Library addresses, and pictures at their uploaded copies. */
export function rewriteBody(p: ImportPage, idByRef: Map<string, string>, imagePath: Map<string, string>): string {
  const dir = p.file.split('/').slice(0, -1).join('/');
  return p.body.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, bang: string, text: string, target: string) => {
    if (/^(https?:|mailto:|tel:|#|\/)/i.test(target)) {
      const m = /notion\.(so|com|site)\/.*?([0-9a-f]{32})/i.exec(target);
      const to = m && idByRef.get(m[2]!.toLowerCase());
      return to && !bang ? `[${text}](/resources/${to})` : whole;
    }
    const t = decode(target);
    if (bang) { const up = imagePath.get(norm(`${dir}/${t}`)); return up ? `![${text}](ramp-file:${up})` : `*[Picture not imported: ${text || t.split('/').pop()}]*`; }
    const id = idOf(t.replace(/\.(md|csv)$/i, '').split('/').pop() || '');
    const to = id && idByRef.get(id);
    return to ? `[${text}](/resources/${to})` : text;
  });
}

export interface LibraryRow {
  id: string; title: string; category: Cat; body: string; summary: string; tags: string[]; department_id: string | null; parent_id: string | null;
  min_level: MinLevel; status: 'draft' | 'published'; source: 'notion'; source_ref: string; source_path: string; sort: number;
}

/** Guess which department a Branch value means: same name, or the department's initials (JTG → Jump Tech Group). */
export function matchDepartment(value: string, departments: { id: string; name: string }[]): string {
  const v = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!v) return '';
  for (const d of departments) {
    const n = d.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const words = d.name.split(/\s+/).filter((w) => !/^(the|and|of|&)$/i.test(w));
    const initials = words.map((w) => w[0]).join('').toLowerCase();
    const abbr = words.map((w, i) => (i === words.length - 1 ? w.slice(0, 2) : w[0])).join('').toLowerCase(); // Mambay Co → mco
    if (n === v || initials === v || abbr === v || (v.length >= 4 && (n.includes(v) || v.includes(n)))) return d.id;
  }
  return '';
}

/** The file handed to another app for the pages set aside: ideas and project notes, with where they came from. */
export function asideFile(pages: ImportPage[], org: string) {
  return JSON.stringify({
    format: 'ramp.set-aside/v1', from: org, exported_at: new Date().toISOString(),
    note: 'Pages left out of the Library on import. kind "idea" is for an ideas workflow; kind "note" is for archived or unsorted project notes.',
    items: pages.filter((p) => p.dest === 'aside').map((p) => ({
      kind: p.asideKind, title: p.title, space: p.path[0] || '', path: p.path, properties: p.props, body: p.body, source: 'notion', source_ref: p.ref,
    })),
  }, null, 1);
}
