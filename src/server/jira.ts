import api, { route } from '@forge/api';
import type { Dataset, OperationalIssue } from '../engine/types';

type JiraResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

type HttpLike = { ok: boolean; status: number; json(): Promise<unknown> };

async function call<T>(res: HttpLike): Promise<JiraResult<T>> {
  if (res.ok) return { ok: true, data: (await res.json()) as T };
  let msg = '';
  try {
    const body = (await res.json()) as { errorMessages?: string[]; errors?: Record<string, string> };
    msg = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join('; ');
  } catch {
    /* ignore */
  }
  return { ok: false, status: res.status, error: msg || `Jira returned HTTP ${res.status}` };
}

/** True when the current user has the Jira administrator global permission. */
export async function isJiraAdmin(): Promise<boolean> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    const r = await call<{ permissions?: { ADMINISTER?: { havePermission?: boolean } } }>(res);
    return r.ok && r.data.permissions?.ADMINISTER?.havePermission === true;
  } catch {
    return false;
  }
}

export async function listProjects(): Promise<Array<{ key: string; name: string }>> {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=100&orderBy=name`);
  const r = await call<{ values: Array<{ key: string; name: string }> }>(res);
  if (!r.ok) throw new Error(r.error);
  return r.data.values.map((p) => ({ key: p.key, name: p.name }));
}

const LABEL_BASE = 'storepulse';

/** Live issues created by StorePulse, read with the current user's permissions. */
export async function fetchLiveIssues(ds: Dataset): Promise<OperationalIssue[]> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jql: `labels = ${LABEL_BASE} OR labels in (${ds.locations.slice(0, 80).map((l) => `store-${l.id}`).join(', ')}) ORDER BY created DESC`,
        fields: ['summary', 'status', 'priority', 'assignee', 'duedate', 'created', 'labels'],
        maxResults: 50,
      }),
    });
    const r = await call<{
      issues: Array<{
        key: string;
        fields: {
          summary: string;
          status?: { name: string };
          priority?: { name: string };
          assignee?: { displayName: string } | null;
          duedate?: string | null;
          created: string;
          labels?: string[];
        };
      }>;
    }>(res);
    if (!r.ok) return [];
    return r.data.issues.map((i): OperationalIssue => {
      const labels = i.fields.labels ?? [];
      const loc = (labels.find((l) => l.startsWith('sp-store-'))?.slice('sp-store-'.length) ?? labels.find((l) => l.startsWith('store-'))?.slice('store-'.length)) ?? '';
      const kind = labels.find((l) => l.startsWith('sp-kind-'))?.slice('sp-kind-'.length) ?? 'follow-up';
      const prio = i.fields.priority?.name;
      return {
        key: i.key,
        summary: i.fields.summary,
        locationId: ds.locationById.has(loc) ? loc : '',
        category: kind.replace(/_/g, ' '),
        priority: prio === 'Highest' || prio === 'High' ? 'High' : prio === 'Low' || prio === 'Lowest' ? 'Low' : 'Medium',
        owner: i.fields.assignee?.displayName ?? 'Unassigned',
        dueDate: i.fields.duedate ?? '9999-12-31',
        status: i.fields.status?.name ?? 'To Do',
        created: i.fields.created.slice(0, 10),
        source: 'jira',
      };
    }).filter((i) => i.locationId !== '');
  } catch {
    return [];
  }
}

/** Sample issues plus live StorePulse-created Jira issues (done issues stay in the list but are not counted as open). */
export async function withLiveIssues(ds: Dataset): Promise<Dataset> {
  const live = await fetchLiveIssues(ds);
  return live.length === 0 ? ds : { ...ds, issues: [...ds.issues, ...live] };
}

function adf(text: string) {
  const paragraphs = text.split(/\n{2,}/).map((block) => ({
    type: 'paragraph',
    content: block
      .split('\n')
      .flatMap((line, idx, arr) => {
        const nodes: Array<Record<string, unknown>> = line ? [{ type: 'text', text: line }] : [];
        if (idx < arr.length - 1) nodes.push({ type: 'hardBreak' });
        return nodes;
      }),
  }));
  return { type: 'doc', version: 1, content: paragraphs.filter((p) => p.content.length > 0) };
}

export interface NewTask {
  summary: string;
  description: string;
  labels: string[];
}

export async function createIssue(projectKey: string, issueType: string, t: NewTask): Promise<{ key: string; id: string }> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        issuetype: { name: issueType },
        summary: t.summary,
        description: adf(t.description),
        labels: [LABEL_BASE, ...t.labels],
      },
    }),
  });
  const r = await call<{ key: string; id: string }>(res);
  if (!r.ok) throw new Error(`Could not create issue in ${projectKey}: ${r.error}`);
  return r.data;
}
