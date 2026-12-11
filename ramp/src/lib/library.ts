// The Library: what kinds of pages there are and who may read them. Shared by Resources, its reader and the admin pages.
import type { Resource } from './types';

export type Cat = Resource['category'];
export const CATS: { value: Cat; label: string; heading: string; one: string; icon: string }[] = [
  { value: 'policy', label: 'Policies', heading: 'Policies', one: 'Policy', icon: 'shield' },
  { value: 'sop', label: 'SOPs', heading: 'Standard operating procedures', one: 'SOP', icon: 'fileText' },
  { value: 'checklist', label: 'Checklists', heading: 'Checklists', one: 'Checklist', icon: 'check' },
  { value: 'template', label: 'Templates', heading: 'Templates', one: 'Template', icon: 'file' },
  { value: 'prompt', label: 'Prompts', heading: 'Prompts', one: 'Prompt', icon: 'chat' },
  { value: 'guide', label: 'Guides', heading: 'Guides', one: 'Guide', icon: 'fileText' },
  { value: 'tool', label: 'Tools', heading: 'Tools', one: 'Tool', icon: 'link' },
  { value: 'other', label: 'Other', heading: 'Other', one: 'Resource', icon: 'folder' },
];
export const catOf = (c: Cat) => CATS.find((x) => x.value === c) || CATS[CATS.length - 1]!;

export type MinLevel = Resource['min_level'];
export const READERS: { value: MinLevel; label: string; short: string }[] = [
  { value: 'trainee', label: 'Everyone on the team', short: 'Everyone' },
  { value: 'employee', label: 'Employees and up (not trainees)', short: 'Employees and up' },
  { value: 'mentor', label: 'Mentors, leads and admins', short: 'Mentors and up' },
  { value: 'lead', label: 'Department leads and admins', short: 'Leads and admins' },
  { value: 'admin', label: 'Admins and owners only', short: 'Admins only' },
];
export const readerOf = (l: MinLevel) => READERS.find((x) => x.value === l) || READERS[0]!;

/** Pages nobody has confirmed in this long are flagged for a fresh look. */
export const REVIEW_DAYS = 180;
export function reviewState(r: { reviewed_at: string | null; updated_at: string; category: Cat }): 'ok' | 'due' | 'never' {
  if (r.category !== 'sop' && r.category !== 'policy' && r.category !== 'checklist') return 'ok';
  if (!r.reviewed_at) return 'never';
  return Date.now() - new Date(r.reviewed_at).getTime() > REVIEW_DAYS * 86400000 ? 'due' : 'ok';
}

export const isInternal = (url: string) => url.trim().startsWith('/');
export const hrefOf = (url: string) => (isInternal(url) || /^https?:\/\//i.test(url) ? url.trim() : `https://${url}`);
