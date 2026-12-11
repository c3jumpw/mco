// A small Markdown reader for Library pages. It builds React elements (never raw HTML), so imported text can't run
// anything. Covers what SOPs use: headings, lists, checklists, tables, quotes, code, links and images.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fileUrl, openFile } from './supabase';

export const FILE_PREFIX = 'ramp-file:';
export const slugOf = (s: string) => s.toLowerCase().replace(/[*_`~[\]()]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';

const safeHref = (u: string) => {
  const t = u.trim();
  if (t.startsWith('/') || t.startsWith('#')) return t;
  if (/^(https?:|mailto:|tel:)/i.test(t)) return t;
  return /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(t) ? `https://${t}` : '';
};

function FileImage({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fileUrl(path, 3600).then((u) => { if (live) setSrc(u); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [path]);
  if (failed) return <span className="text-sm text-muted italic">[Picture unavailable{alt ? `: ${alt}` : ''}]</span>;
  if (!src) return <span className="block h-24 rounded-xl bg-chip animate-pulse" aria-label="Loading picture" />;
  return <img src={src} alt={alt} loading="lazy" className="max-w-full h-auto rounded-xl border border-line" />;
}

function image(src: string, alt: string, key: number): ReactNode {
  if (src.startsWith(FILE_PREFIX)) return <FileImage key={key} path={src.slice(FILE_PREFIX.length)} alt={alt} />;
  if (/^https:\/\//i.test(src)) return <img key={key} src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="max-w-full h-auto rounded-xl border border-line" />;
  return <span key={key} className="text-sm text-muted italic">[Picture not imported{alt ? `: ${alt}` : ''}]</span>;
}

const INLINE = /(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\))|(`([^`]+)`)|(\*\*([^*]+?)\*\*)|(__([^_]+?)__)|(~~([^~]+?)~~)|(\*([^*\s][^*]*?)\*)|(\b_([^_\s][^_]*?)_\b)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/;

export function inline(text: string, depth = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(b|strong|i|em|u|span|aside|p|mark)[^>]*>/gi, '');
  let k = 0;
  while (rest) {
    const m = depth < 4 ? INLINE.exec(rest) : null;
    if (!m) { out.push(rest); break; }
    if (m.index) out.push(rest.slice(0, m.index));
    const key = k++;
    if (m[1]) out.push(image(m[3]!, m[2] || '', key));
    else if (m[4]) {
      const kids = inline(m[5]!, depth + 1);
      if (m[6]!.startsWith(FILE_PREFIX)) {
        const path = m[6]!.slice(FILE_PREFIX.length);
        out.push(<button key={key} type="button" onClick={() => { openFile(path).catch(() => {}); }} className="inline-flex items-baseline gap-1 text-brand-ink font-semibold underline underline-offset-2 cursor-pointer break-words text-left">📎 {kids}</button>);
        rest = rest.slice(m.index + m[0].length);
        continue;
      }
      const href = safeHref(m[6]!);
      if (!href) out.push(<Fragment key={key}>{kids}</Fragment>);
      else if (href.startsWith('/')) out.push(<Link key={key} to={href} className="text-brand-ink font-semibold underline underline-offset-2">{kids}</Link>);
      else out.push(<a key={key} href={href} target={href.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer" className="text-brand-ink font-semibold underline underline-offset-2 break-words">{kids}</a>);
    }
    else if (m[7]) out.push(<code key={key} className="px-1.5 py-0.5 rounded-md bg-chip text-[0.9em] font-mono break-words">{m[8]}</code>);
    else if (m[9] || m[11]) out.push(<strong key={key} className="font-semibold text-ink">{inline((m[10] || m[12])!, depth + 1)}</strong>);
    else if (m[13]) out.push(<s key={key}>{inline(m[14]!, depth + 1)}</s>);
    else if (m[15] || m[17]) out.push(<em key={key}>{inline((m[16] || m[18])!, depth + 1)}</em>);
    else if (m[19]) out.push(<a key={key} href={m[19]} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline underline-offset-2 break-all">{m[19].replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)}</a>);
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

type Item = { indent: number; ordered: boolean; check: boolean | null; text: string };
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(\[( |x|X)\]\s+)?(.*)$/;
const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function list(items: Item[], key: number): ReactNode {
  // Nest by indent: children are the items that follow with a deeper indent.
  const build = (from: number, indent: number): [ReactNode[], number] => {
    const nodes: ReactNode[] = [];
    let i = from;
    while (i < items.length && items[i]!.indent >= indent) {
      const it = items[i]!;
      let sub: ReactNode = null;
      let next = i + 1;
      if (next < items.length && items[next]!.indent > it.indent) {
        const [kids, end] = build(next, items[next]!.indent);
        const Tag = items[next]!.ordered ? 'ol' : 'ul';
        sub = <Tag className={items[next]!.ordered ? 'list-decimal pl-6 mt-1.5 flex flex-col gap-1.5' : 'list-disc pl-6 mt-1.5 flex flex-col gap-1.5'}>{kids}</Tag>;
        next = end;
      }
      nodes.push(
        <li key={i} className={it.check !== null ? 'list-none -ml-6 flex gap-2.5' : undefined}>
          {it.check !== null && <span aria-hidden="true" className={`mt-1 w-[18px] h-[18px] rounded-[5px] border shrink-0 flex items-center justify-center text-[11px] font-bold ${it.check ? 'bg-brand border-brand text-white' : 'border-field bg-white'}`}>{it.check ? '✓' : ''}</span>}
          <span className="min-w-0">{it.check !== null && <span className="sr-only">{it.check ? 'Done: ' : 'To do: '}</span>}{inline(it.text)}{sub}</span>
        </li>);
      i = next;
    }
    return [nodes, i];
  };
  const [nodes] = build(0, items[0]!.indent);
  const Tag = items[0]!.ordered ? 'ol' : 'ul';
  return <Tag key={key} className={`${items[0]!.ordered ? 'list-decimal' : 'list-disc'} pl-6 flex flex-col gap-1.5`}>{nodes}</Tag>;
}

export interface Heading { level: number; text: string; id: string }
export function headingsOf(text: string): Heading[] {
  const seen: Record<string, number> = {};
  const out: Heading[] = [];
  let fence = false;
  for (const l of text.split('\n')) {
    if (/^\s*```/.test(l)) { fence = !fence; continue; }
    const m = !fence && /^(#{1,4})\s+(.+?)\s*#*$/.exec(l);
    if (!m) continue;
    const plain = m[2]!.replace(/<[^>]+>/g, '').replace(/[*_`~]/g, '').trim();
    if (!plain) continue;
    let id = slugOf(plain);
    seen[id] = (seen[id] || 0) + 1;
    if (seen[id]! > 1) id = `${id}-${seen[id]}`;
    out.push({ level: m[1]!.length, text: plain, id });
  }
  return out;
}

const H_CLS = ['', 'font-display text-2xl font-bold mt-4', 'font-display text-xl font-bold mt-4', 'font-display text-lg font-semibold mt-3', 'text-base font-semibold mt-2'];

export function Markdown({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const heads = headingsOf(text);
  let h = 0;
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    if (/^\s*```/.test(l)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) buf.push(lines[i++]!);
      i++;
      out.push(<pre key={k++} className="rounded-xl bg-[#0F172A] text-[#E2E8F0] text-[13px] leading-relaxed p-4 overflow-x-auto whitespace-pre-wrap break-words font-mono">{buf.join('\n')}</pre>);
      continue;
    }
    const hm = /^(#{1,4})\s+(.+?)\s*#*$/.exec(l);
    if (hm) {
      const head = heads[h++];
      const lvl = hm[1]!.length;
      const Tag = (`h${Math.min(lvl + 1, 5)}`) as 'h2' | 'h3' | 'h4' | 'h5';
      out.push(<Tag key={k++} id={head?.id} className={`${H_CLS[lvl]} text-ink scroll-mt-24 first:mt-0`}>{inline(hm[2]!)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push(<hr key={k++} className="border-line my-1" />); i++; continue; }
    if (/^\s*>/.test(l)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) buf.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      out.push(<blockquote key={k++} className="border-l-4 border-brand bg-brand-soft/50 rounded-r-xl px-4 py-3 text-ink-2"><Markdown text={buf.join('\n')} /></blockquote>);
      continue;
    }
    if (isRow(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const head = cells(l);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isRow(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(
        <div key={k++} className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-[15px] border-collapse">
            <thead><tr>{head.map((c, j) => <th key={j} scope="col" className="text-left align-top font-semibold bg-chip px-3 py-2 border-b border-line">{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri} className="border-t border-line-2 first:border-t-0">{head.map((_, j) => <td key={j} className="align-top px-3 py-2">{inline(r[j] || '')}</td>)}</tr>)}</tbody>
          </table>
        </div>);
      continue;
    }
    if (LIST.test(l)) {
      const items: Item[] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (m) {
          items.push({ indent: m[1]!.replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]!), check: m[3] ? /x/i.test(m[4]!) : null, text: m[5]! });
          i++;
        } else if (lines[i]!.trim() && /^\s{2,}/.test(lines[i]!) && items.length) {
          items[items.length - 1]!.text += `\n${lines[i]!.trim()}`;
          i++;
        } else break;
      }
      out.push(list(items, k++));
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(```|#{1,4}\s|>)/.test(lines[i]!) && !LIST.test(lines[i]!) && !(isRow(lines[i]!) && buf.length === 0)) buf.push(lines[i++]!);
    if (!buf.length) buf.push(lines[i++]!);
    out.push(<p key={k++} className="whitespace-pre-wrap break-words">{inline(buf.join('\n'))}</p>);
  }
  return <div className={className || 'flex flex-col gap-3.5 text-base leading-relaxed text-ink-2'}>{out}</div>;
}
