// Held for a later RAMP release (MK, 2026-12-11): not rendered anywhere. To bring it back, render <AgentPacks /> on Admin › Roles
// and restore its guide step, tip and setting (see the RAMP 1.10 commit).
// Agent packs card on Roles and departments: download a role's playbook for an AI agent, or copy it as one text.
import { useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { q, useAsync } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { READERS, type MinLevel } from '../../lib/library';
import { buildAgentPack, zipPack, type PackModule, type PackResource } from '../../lib/agent-pack';
import { plural } from '../../lib/util';
import type { Department, JobRole, RoleModule } from '../../lib/types';
import { Button, Card, ErrorBox, Field, Notice, Select, Skeleton, useToast } from '../../ui';
import { copyText } from './ops-common';
import { SectionHead } from './setup-kit';

const MOD_COLS = 'id,title,track,summary,objectives,blocks,status,required,sort,updated_at';
const RES_COLS = 'id,title,category,url,body,summary,tags,department_id,job_role_id,parent_id,min_level,status,reviewed_at,updated_at,sort';

type Props = { roles: JobRole[]; depts: Department[]; links: RoleModule[] };

/** Only the workspace owner (and RAMP platform admins) can make agent packs; other admins see why. */
export function AgentPacks(props: Props) {
  const { me, isSuper } = useSession();
  if (me?.level === 'owner' || isSuper) return <AgentPacksBody {...props} />;
  return (
    <Card>
      <SectionHead title="Agent packs" subtitle="Give an AI agent a role’s playbook." />
      <Notice icon="info">Only the workspace owner can make agent packs. Ask them if an agent needs one.</Notice>
    </Card>
  );
}

function AgentPacksBody({ roles, depts, links }: Props) {
  const { org } = useSession();
  const toast = useToast();
  const [roleId, setRoleId] = useState('');
  const [upTo, setUpTo] = useState<MinLevel>('trainee');
  const [busy, setBusy] = useState<'zip' | 'copy' | null>(null);

  const { data, error, loading, reload } = useAsync(async () => {
    const [modules, resources] = await Promise.all([
      q<PackModule[]>(supabase.from('ramp_modules').select(MOD_COLS).eq('status', 'published')),
      q<PackResource[]>(supabase.from('ramp_resources').select(RES_COLS).eq('status', 'published')),
    ]);
    return { modules, resources };
  }, []);

  const role = roles.find((r) => r.id === roleId) || null;
  const pack = useMemo(() => (data && org
    ? buildAgentPack({ org: org.name, role, modules: data.modules, links, resources: data.resources, departments: depts, upTo })
    : null), [data, org, role, links, depts, upTo]);

  async function download() {
    if (!pack) return;
    setBusy('zip');
    try {
      const bytes = zipPack(pack);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `${pack.name}.zip` });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('Agent pack downloaded. Add playbook.md to the agent’s Claude Project or its office profile.');
    } finally { setBusy(null); }
  }

  async function copy() {
    if (!pack) return;
    setBusy('copy');
    try {
      if (await copyText(pack.playbook)) toast('Playbook copied. Paste it into the agent’s instructions or knowledge.');
      else toast('Couldn’t copy. Download the pack instead.', 'bad');
    } finally { setBusy(null); }
  }

  const empty = pack && !pack.modules.length && !pack.resources.length;
  const sizeKb = pack ? Math.max(1, Math.round(new Blob([pack.playbook]).size / 1024)) : 0;

  return (
    <Card className="flex flex-col gap-4" as="section">
      <SectionHead title="Agent packs"
        subtitle="Give an AI agent the same playbook as a person in a role: the published company training, the role’s training and the Library pages it may read, as plain text for a Claude Project or an office bot." />
      {loading && !data && <Skeleton rows={2} />}
      {error && !data && <ErrorBox error={error} onRetry={reload} />}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Role">
              <Select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                <option value="">Company pack (everyone)</option>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
              </Select>
            </Field>
            <Field label="Library pages up to" hint="Agents get pages for everyone unless you choose more.">
              <Select value={upTo} onChange={(e) => setUpTo(e.target.value as MinLevel)}>
                {READERS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </Select>
            </Field>
          </div>
          {pack && (
            <p className="text-sm text-ink-2">
              {plural(pack.modules.length, 'training module')} and {plural(pack.resources.length, 'Library page')}, about {sizeKb} KB of text. Only published items are included.
            </p>
          )}
          {upTo !== 'trainee' && upTo !== 'employee' && (
            <Notice tone="warn" icon="alert">Pages for mentors, leads or admins will leave RAMP inside this pack. Share it only with agents you trust with them.</Notice>
          )}
          {empty && <Notice tone="brand" icon="info">Nothing is published for this role yet. Publish modules or Library pages first.</Notice>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon="download" onClick={download} loading={busy === 'zip'} disabled={!pack || !!empty}>Download pack</Button>
            <Button icon="copy" onClick={copy} loading={busy === 'copy'} disabled={!pack || !!empty}>Copy playbook</Button>
          </div>
        </>
      )}
    </Card>
  );
}
