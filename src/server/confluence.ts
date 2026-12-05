import api, { route } from '@forge/api';

export interface Playbook {
  title: string;
  url: string;
  space: string | null;
  excerpt: string;
  lastModified: string | null;
}

export type PlaybookResult =
  | { available: true; label: string; query: string; playbooks: Playbook[] }
  | { available: false; message: string };

interface SearchResponse {
  results?: Array<{
    title?: string;
    excerpt?: string;
    url?: string;
    lastModified?: string;
    resultGlobalContainer?: { title?: string };
    content?: { _links?: { webui?: string } };
  }>;
  _links?: { base?: string };
}

/** Keep letters, digits, spaces and hyphens so user text cannot alter the CQL query. */
export function sanitizeQuery(q: unknown): string {
  return String(q ?? '')
    .replace(/[^\p{L}\p{N} -]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * Find approved playbooks: Confluence pages that carry the configured label and
 * match the query. Runs as the current user, so Confluence permissions apply.
 */
export async function searchPlaybooks(label: string, query: unknown, limit = 5): Promise<PlaybookResult> {
  const q = sanitizeQuery(query);
  const cql = `type = page AND label = "${label}"${q ? ` AND text ~ "${q}"` : ''} ORDER BY lastmodified DESC`;
  const max = Math.min(Math.max(1, Math.floor(limit)), 10);
  let res;
  try {
    res = await api.asUser().requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${max}`, {
      headers: { Accept: 'application/json' },
    });
  } catch {
    return { available: false, message: 'Confluence could not be reached. Install the app in Confluence to enable playbook search.' };
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    return {
      available: false,
      message: 'Playbook search is not available. The app must be installed in Confluence and you need access to Confluence.',
    };
  }
  if (!res.ok) return { available: false, message: `Confluence search failed (HTTP ${res.status}).` };

  const body = (await res.json()) as SearchResponse;
  const base = body._links?.base ?? '';
  const playbooks: Playbook[] = (body.results ?? []).map((r) => ({
    title: r.title ?? 'Untitled',
    url: r.url ? `${base}${r.url}` : '',
    space: r.resultGlobalContainer?.title ?? null,
    excerpt: (r.excerpt ?? '').replace(/@@@(end)?hl@@@/g, '').replace(/\s+/g, ' ').trim().slice(0, 300),
    lastModified: r.lastModified ?? null,
  }));
  return { available: true, label, query: q, playbooks };
}
