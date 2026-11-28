import { describe, expect, it } from 'vitest';
import { lookUp } from './lookup';

const reply = (body: unknown, ok = true) => (async () => ({ ok, status: ok ? 200 : 503, json: async () => body })) as unknown as typeof fetch;

describe('looking an answer up', () => {
  it('returns the best match with its opening lines', async () => {
    let asked = '';
    const fetcher = (async (url: string) => {
      asked = url;
      return { ok: true, status: 200, json: async () => ({ query: { pages: { 2: { index: 2, title: 'Other' , fullurl: 'https://en.wikipedia.org/wiki/Other' }, 1: { index: 1, title: 'Cronus', extract: ' A Titan. ', fullurl: 'https://en.wikipedia.org/wiki/Cronus' } } } }) };
    }) as unknown as typeof fetch;
    expect(await lookUp('Kronos & co', fetcher)).toEqual({ title: 'Cronus', extract: 'A Titan.', url: 'https://en.wikipedia.org/wiki/Cronus' });
    expect(asked).toContain('gsrsearch=Kronos+%26+co');
  });

  it('says so when nothing matches, and fails when Wikipedia does', async () => {
    expect(await lookUp('zzzz', reply({ batchcomplete: '' }))).toBeNull();
    await expect(lookUp('x', reply({}, false))).rejects.toThrow('503');
  });
});
