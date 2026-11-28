/**
 * Looking an answer up for the host, so a disputed one can be settled from the console. The
 * server asks Wikipedia for the best match and passes back its opening lines: the host's page may
 * only talk to this server, and a phone in the middle of a show should not have to leave it.
 */
import type { AnswerLookup } from '@buzzoff/shared';

const API = 'https://en.wikipedia.org/w/api.php';
const TIMEOUT_MS = 5000;
const MAX_EXTRACT = 320;

interface WikiPage {
  index?: number;
  title?: string;
  extract?: string;
  fullurl?: string;
}

/** The article that best matches `term`, or null when nothing does. Throws when Wikipedia cannot be reached. */
export async function lookUp(term: string, fetcher: typeof fetch = fetch): Promise<AnswerLookup | null> {
  const query = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrsearch: term, gsrlimit: '1',
    prop: 'extracts|info', exintro: '1', explaintext: '1', exsentences: '2', inprop: 'url', redirects: '1',
  });
  // Wikipedia asks automated clients to say what they are. Nothing about the server or its players is sent.
  const res = await fetcher(`${API}?${query}`, { headers: { 'User-Agent': 'BuzzOff quiz host (answer lookup)' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Wikipedia answered ${res.status}`);
  const data = (await res.json()) as { query?: { pages?: Record<string, WikiPage> } };
  const [page] = Object.values(data.query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (!page?.title || !page.fullurl) return null;
  const extract = (page.extract ?? '').trim();
  // Enough to settle an argument, short enough to read at a glance on a phone.
  return { title: page.title, extract: extract.length > MAX_EXTRACT ? `${extract.slice(0, extract.lastIndexOf(' ', MAX_EXTRACT))}…` : extract, url: page.fullurl };
}
