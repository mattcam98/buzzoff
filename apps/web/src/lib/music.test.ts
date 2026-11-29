import { expect, test } from 'vitest';
import { SONGS } from './music';

// A tune hands over to the next on its last beat, so every part has to fill the loop exactly.
test.each(Object.entries(SONGS))('%s: every part is as long as the loop', (_name, song) => {
  for (const [part, { notes }] of Object.entries(song.parts)) {
    const end = Math.max(...notes.map((n: { step: number; steps: number }) => n.step + n.steps));
    expect(end, part).toBeLessThanOrEqual(song.steps);
    // A trailing rest leaves no note, so only the bar count can be checked for an early end.
    expect(Math.ceil(end / 8), part).toBe(song.steps / 8);
  }
});
