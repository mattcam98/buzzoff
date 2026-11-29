/**
 * The background music on the shared screen. Like every other sound in BuzzOff
 * it is synthesised, so there are no audio files and nothing to license: the
 * tunes below are BuzzOff's own, written out as note lists, and a small
 * sequencer plays them against the Web Audio clock.
 *
 * The music follows the game. The theme plays in the lobby and between rounds,
 * thins out to a backing while a clue is being chosen, gives way to a quiet
 * pulse while a question is live, and stops altogether whenever someone is
 * answering or an answer is being revealed.
 */
import type { PublicView } from '@buzzoff/shared';
import { audioGraph, LONG_SOUNDS, type SoundName } from './sound';

export type Mood = 'theme' | 'bed' | 'think' | 'tension';

// ---------------------------------------------------------------- notation

interface Note {
  /** Position and length in eighth notes. */
  step: number;
  steps: number;
  freqs: number[];
}

const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "C#4" as a frequency in hertz. */
function hz(name: string): number {
  const m = /^([A-G])([#b]?)(\d)$/.exec(name);
  if (!m) throw new Error(`Not a note: ${name}`);
  const midi = SEMITONES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12;
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * Bars of music, one string each, in eighth notes: "C4:2 E4+G4 -:3 x:2" is
 * a C for two steps, a chord for one, three steps of rest and a drum hit.
 */
function line(...bars: string[]): Note[] {
  const notes: Note[] = [];
  let step = 0;
  for (const bar of bars) {
    for (const token of bar.trim().split(/\s+/)) {
      const [pitch, length = '1'] = token.split(':');
      const steps = Number(length);
      if (pitch !== '-') notes.push({ step, steps, freqs: pitch === 'x' ? [0] : pitch.split('+').map(hz) });
      step += steps;
    }
    // Every bar is four beats. A miscounted one would drag the whole part out of time, so it fails loudly instead.
    if (step % 8) throw new Error(`Not a full bar: ${bar}`);
  }
  return notes;
}

// ---------------------------------------------------------------- instruments

interface Patch {
  type: OscillatorType;
  /** Low-pass cutoff in hertz, to take the edge off a bright wave. */
  cutoff?: number;
  attack?: number;
  /** Ring out over this many seconds instead of holding for the note's length. */
  decay?: number;
  /** Frequency multiplier, for overtones. */
  ratio?: number;
}

function osc(c: BaseAudioContext, out: AudioNode, t: number, dur: number, freq: number, gain: number, p: Patch) {
  const source = c.createOscillator();
  const env = c.createGain();
  const attack = p.attack ?? 0.008;
  const end = t + (p.decay ?? dur);
  source.type = p.type;
  source.frequency.value = freq * (p.ratio ?? 1);
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(gain, t + attack);
  if (!p.decay) env.gain.setValueAtTime(gain, Math.max(t + attack, end - 0.04));
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  let node: AudioNode = source;
  if (p.cutoff) {
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = p.cutoff;
    node = source.connect(filter);
  }
  node.connect(env).connect(out);
  source.start(t);
  source.stop(end + 0.05);
}

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

function noise(c: BaseAudioContext, out: AudioNode, t: number, dur: number, gain: number, type: BiquadFilterType, freq: number) {
  let buffer = noiseBuffers.get(c);
  if (!buffer) {
    buffer = c.createBuffer(1, c.sampleRate / 2, c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(c, buffer);
  }
  const source = c.createBufferSource();
  const filter = c.createBiquadFilter();
  const env = c.createGain();
  source.buffer = buffer;
  filter.type = type;
  filter.frequency.value = freq;
  env.gain.setValueAtTime(gain, t);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  source.connect(filter).connect(env).connect(out);
  source.start(t);
  source.stop(t + dur + 0.02);
}

type Voice = (c: BaseAudioContext, out: AudioNode, t: number, dur: number, freq: number, gain: number) => void;

const VOICES = {
  // A bright, brassy lead with a softer octave underneath it.
  lead: (c, out, t, dur, freq, gain) => {
    osc(c, out, t, dur, freq, gain, { type: 'sawtooth', cutoff: 2400, attack: 0.02 });
    osc(c, out, t, dur, freq, gain * 0.5, { type: 'triangle', ratio: 0.5, attack: 0.02 });
  },
  // Short horn-section stabs.
  stab: (c, out, t, dur, freq, gain) => osc(c, out, t, Math.min(dur, 0.16), freq, gain, { type: 'sawtooth', cutoff: 1700 }),
  // The octave on top is what a small TV speaker actually reproduces.
  bass: (c, out, t, dur, freq, gain) => {
    osc(c, out, t, dur, freq, gain, { type: 'triangle', cutoff: 900 });
    osc(c, out, t, dur, freq, gain * 0.45, { type: 'sine', ratio: 2 });
  },
  // A marimba-like pluck: a quick knock and a rounder tone that rings on.
  pluck: (c, out, t, _dur, freq, gain) => {
    osc(c, out, t, 0, freq, gain, { type: 'sine', decay: 0.5, attack: 0.004 });
    osc(c, out, t, 0, freq, gain * 0.3, { type: 'sine', ratio: 4, decay: 0.09, attack: 0.002 });
  },
  // A music-box bell for slow melodies.
  bell: (c, out, t, dur, freq, gain) => {
    osc(c, out, t, 0, freq, gain, { type: 'triangle', decay: Math.max(0.6, dur * 1.3), attack: 0.005 });
    osc(c, out, t, 0, freq, gain * 0.2, { type: 'sine', ratio: 3, decay: 0.3, attack: 0.003 });
  },
  kick: (c, out, t, _dur, _freq, gain) => {
    const source = c.createOscillator();
    const env = c.createGain();
    source.frequency.setValueAtTime(130, t);
    source.frequency.exponentialRampToValueAtTime(48, t + 0.11);
    env.gain.setValueAtTime(gain, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    source.connect(env).connect(out);
    source.start(t);
    source.stop(t + 0.2);
  },
  snare: (c, out, t, _dur, _freq, gain) => {
    noise(c, out, t, 0.11, gain, 'bandpass', 1900);
    osc(c, out, t, 0, 190, gain * 0.5, { type: 'triangle', decay: 0.07, attack: 0.002 });
  },
  hat: (c, out, t, _dur, _freq, gain) => noise(c, out, t, 0.035, gain, 'highpass', 7000),
  // A clock: tick, then a lower tock.
  tick: (c, out, t, _dur, _freq, gain) => osc(c, out, t, 0, 1250, gain, { type: 'sine', decay: 0.05, attack: 0.002 }),
  tock: (c, out, t, _dur, _freq, gain) => osc(c, out, t, 0, 880, gain, { type: 'sine', decay: 0.06, attack: 0.002 }),
} satisfies Record<string, Voice>;

// ---------------------------------------------------------------- the tunes

interface Part {
  voice: keyof typeof VOICES;
  gain: number;
  notes: Note[];
}

interface Song {
  bpm: number;
  /** Where the off-beat eighth falls within a beat: 0.5 is straight, two thirds is a shuffle. */
  offbeat: number;
  /** Length of the loop in eighth notes. */
  steps: number;
  parts: Record<string, Part>;
}

const every = (bars: number, bar: string) => Array.from({ length: bars }, () => bar);

// Shared chord voicings, kept in the middle of the keyboard.
const C6 = 'E4+G4+A4+C5';
const A7 = 'E4+G4+A4+C#5';
const Dm7 = 'F4+A4+C5+D5';
const G7 = 'F4+G4+B4+D5';
const Fsdim = 'F#4+A4+C5+Eb5';
const CoverG = 'G4+A4+C5+E5';
/** Two off-beat stabs in a bar, the way a horn section answers a melody. */
const comp = (first: string, second = first) => `-:3 ${first} -:2 ${second} -`;
const CMaj7 = 'E4+G4+B4+C5';
const FMaj7 = 'E4+F4+A4+C5';
const Em7 = 'D4+E4+G4+B4';
const TRIADS: Record<string, string> = { C: 'E4+G4+C5', Am: 'E4+A4+C5', F: 'F4+A4+C5', G: 'D4+G4+B4', Em: 'E4+G4+B4' };
/** Disco off-beat chords: on every "and", the last one held. */
const skank = (chord: string) => `- ${chord} - ${chord} - ${chord} - ${chord}`;

export const SONGS = {
  /**
   * The BuzzOff theme: a sixteen-bar shuffle in C, the key the fanfares and
   * stings are already in. Eight bars of tune over a walking bass, then an
   * eight-bar answer that starts on the F chord and walks back home.
   */
  theme: {
    bpm: 132,
    offbeat: 2 / 3,
    steps: 128,
    parts: {
      lead: {
        voice: 'lead',
        gain: 0.085,
        notes: line(
          'G4 C5 E5:2 - E5 G5:2',
          'A5:3 G5 E5:2 C#5:2',
          'D5 F5 A5:2 - A5 C6:2',
          'B5:3 A5 G5:2 F5 D5',
          'E5 G5 C6:2 - C6 A5:2',
          'G5:2 E5 C#5 E5:2 A4:2',
          'D5 E5 F5 A5 G5 B5 D6:2',
          'C6:3 - G5 E5 C5:2',
          'A5:2 C6 A5 F5:2 -:2',
          'A5:2 C6 A5 Eb5:2 -:2',
          'G5:2 C6 G5 E5:2 -:2',
          'G5 E5 C#5 E5 A5:4',
          'F5 A5 D6:2 C6 A5 F5:2',
          'G5 B5 D6:2 B5 G5 F5:2',
          'E5:2 G5:2 C6:3 -',
          '-:2 G5 F5 D5 B4 -:2',
        ),
      },
      comp: {
        voice: 'stab',
        gain: 0.03,
        notes: line(
          comp(C6), comp(A7), comp(Dm7), comp(G7), comp(C6), comp(A7), comp(Dm7, G7), comp(C6, G7),
          comp(Dm7), comp(Fsdim), comp(CoverG), comp(A7), comp(Dm7), comp(G7), comp(C6), comp(G7),
        ),
      },
      bass: {
        voice: 'bass',
        gain: 0.13,
        notes: line(
          'C2:2 E2:2 G2:2 A2:2',
          'A2:2 C#3:2 E3:2 C#3:2',
          'D2:2 F2:2 A2:2 C3:2',
          'G2:2 B2:2 D3:2 B2:2',
          'C2:2 E2:2 G2:2 A2:2',
          'A2:2 G2:2 E2:2 C#2:2',
          'D2:2 F2:2 G2:2 B2:2',
          'C3:2 G2:2 C2:2 G2:2',
          'F2:2 A2:2 C3:2 A2:2',
          'F#2:2 A2:2 C3:2 Eb3:2',
          'G2:2 C3:2 E3:2 C3:2',
          'A2:2 G2:2 E2:2 C#2:2',
          'D2:2 F2:2 A2:2 C3:2',
          'G2:2 B2:2 D3:2 F3:2',
          'C3:2 E3:2 G3:2 E3:2',
          'G2:2 F2:2 E2:2 D2:2',
        ),
      },
      // The ride pattern of a shuffle: ding, ding-a-ding.
      hat: { voice: 'hat', gain: 0.05, notes: line(...every(16, 'x:2 x x x:2 x x')) },
      kick: { voice: 'kick', gain: 0.16, notes: line(...every(16, 'x:4 x:4')) },
      snare: { voice: 'snare', gain: 0.07, notes: line(...every(16, '-:2 x:4 x:2')) },
    },
  },

  /**
   * Second lobby tune: straight-eighth disco in C, a contrast in feel to the
   * shuffle. Four-on-the-floor, octave bass, and the I–vi–IV–V loop with a
   * bridge that climbs to the top of the tune before coming home.
   */
  bounce: {
    bpm: 120,
    offbeat: 0.5,
    steps: 128,
    parts: {
      lead: {
        voice: 'lead',
        gain: 0.08,
        notes: line(
          'E5:2 G5 E5 C5:2 D5 E5',
          'C5:2 A4:2 -:2 E5 C5',
          'F5:2 A5 F5 C5:2 D5 F5',
          'D5:4 -:2 B4 D5',
          'E5:2 G5 E5 C6:2 B5 A5',
          'G5:2 E5:2 -:2 E5 G5',
          'A5 G5 F5 E5 D5:2 E5 F5',
          'G5:4 -:4',
          'A5:3 G5 F5:2 C5:2',
          'B5:3 A5 G5:2 D5:2',
          'G5:2 B5:2 E6:2 D6 B5',
          'C6:4 A5:2 -:2',
          'A5 C6 A5 F5 C5:2 F5 A5',
          'B5 D6 B5 G5 D5:2 F5 G5',
          'E5:2 G5:2 C6:4',
          '-:2 G5 E5 D5:2 B4 -',
        ),
      },
      comp: {
        voice: 'stab',
        gain: 0.03,
        notes: line(...['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G', 'F', 'G', 'Em', 'Am', 'F', 'G', 'C', 'G'].map((c) => skank(TRIADS[c]))),
      },
      bass: {
        voice: 'bass',
        gain: 0.12,
        notes: line(...['C', 'A', 'F', 'G', 'C', 'A', 'F', 'G', 'F', 'G', 'E', 'A', 'F', 'G', 'C', 'G'].map((r) => every(4, `${r}2 ${r}3`).join(' '))),
      },
      hat: { voice: 'hat', gain: 0.045, notes: line(...every(16, '- x - x - x - x')) },
      kick: { voice: 'kick', gain: 0.15, notes: line(...every(16, 'x:2 x:2 x:2 x:2')) },
      snare: { voice: 'snare', gain: 0.06, notes: line(...every(16, '-:2 x:2 -:2 x:2')) },
    },
  },

  /**
   * Third lobby tune: a marimba samba on the ii–V–I that runs through the
   * theme, built on the 3-3-2 tresillo, with a woodblock playing son clave.
   */
  samba: {
    bpm: 104,
    offbeat: 0.5,
    steps: 128,
    parts: {
      lead: {
        voice: 'pluck',
        gain: 0.1,
        notes: line(
          'A5:3 F5:3 D5:2',
          'B5:3 G5:3 F5:2',
          'E5:3 G5:3 C6:2',
          'C#6:3 A5:3 E5:2',
          'F5 A5 D6:2 C6 A5 F5:2',
          'G5 B5 D6:2 B5 G5 F5:2',
          'E5:2 G5:2 C6:2 E6:2',
          'C6:4 -:4',
          'A5:3 C6:3 A5:2',
          'G5:3 B5:3 G5:2',
          'F5:3 A5:3 F5:2',
          'D5 F5 G5 B5 D6:4',
          'E6:3 D6:3 B5:2',
          'C#6:3 A5:3 G5:2',
          'F5 E5 D5 F5 A5:2 C6:2',
          'B5:3 D6:3 -:2',
        ),
      },
      comp: {
        voice: 'stab',
        gain: 0.026,
        notes: line(...[Dm7, G7, CMaj7, A7, Dm7, G7, CMaj7, CMaj7, FMaj7, Em7, Dm7, G7, Em7, A7, Dm7, G7].map((c) => `${c} -:2 ${c} -:2 ${c} -`)),
      },
      bass: {
        voice: 'bass',
        gain: 0.12,
        notes: line(
          ...['D2 A2', 'G2 D3', 'C3 G2', 'A2 E2', 'D2 A2', 'G2 D3', 'C3 G2', 'C3 G2', 'F2 C3', 'E2 B2', 'D2 A2', 'G2 D3', 'E2 B2', 'A2 E2', 'D2 A2', 'G2 D3'].map(
            (rf) => {
              const [root, fifth] = rf.split(' ');
              return `${root}:3 ${root} ${fifth}:3 ${fifth}`;
            },
          ),
        ),
      },
      // A shaker on every eighth.
      hat: { voice: 'hat', gain: 0.03, notes: line(...every(16, 'x x x x x x x x')) },
      kick: { voice: 'kick', gain: 0.12, notes: line(...every(16, 'x:4 x:4')) },
      // 3-2 son clave, two bars long.
      clave: { voice: 'tock', gain: 0.05, notes: line(...every(8, 'x:3 x:3 x:2 -:2 x:2 x:4')) },
    },
  },

  /**
   * Thinking music for the written final: a music box over a ticking clock,
   * in A minor so that it sits apart from the theme without clashing with it.
   */
  think: {
    bpm: 100,
    offbeat: 0.5,
    steps: 64,
    parts: {
      melody: {
        voice: 'bell',
        gain: 0.085,
        notes: line(
          'C6:3 B5 A5:4',
          'A5:3 G5 F5:4',
          'G5:3 A5 G5:2 E5:2',
          'D5:6 -:2',
          'C6:3 B5 A5:2 E6:2',
          'D6:3 C6 A5:4',
          'F5:2 A5:2 D6:2 F6:2',
          'E6:4 -:2 G#5 B5',
        ),
      },
      arp: {
        voice: 'pluck',
        gain: 0.06,
        notes: line(
          'A3 E4 A4 C5 E5 C5 A4 E4',
          'F3 C4 F4 A4 C5 A4 F4 C4',
          'C4 G4 C5 E5 G5 E5 C5 G4',
          'G3 D4 G4 B4 D5 B4 G4 D4',
          'A3 E4 A4 C5 E5 C5 A4 E4',
          'F3 C4 F4 A4 C5 A4 F4 C4',
          'D4 A4 D5 F5 A5 F5 D5 A4',
          'E4 G#4 B4 D5 E5 D5 B4 G#4',
        ),
      },
      bass: {
        voice: 'bass',
        gain: 0.1,
        notes: line('A2:4 A2:4', 'F2:4 F2:4', 'C3:4 C3:4', 'G2:4 G2:4', 'A2:4 A2:4', 'F2:4 F2:4', 'D3:4 D3:4', 'E2:4 E2:4'),
      },
      tick: { voice: 'tick', gain: 0.07, notes: line(...every(8, 'x:4 x:4')) },
      tock: { voice: 'tock', gain: 0.07, notes: line(...every(8, '-:2 x:4 x:2')) },
    },
  },

  /**
   * The other half of the thinking music: the same box and clock, at the same
   * tempo, coming down the Andalusian cadence (Am–G–F–E) instead.
   */
  musicBox: {
    bpm: 100,
    offbeat: 0.5,
    steps: 64,
    parts: {
      melody: {
        voice: 'bell',
        gain: 0.085,
        notes: line(
          'E5:2 A5:2 C6:2 B5 A5',
          'B5:4 G5:2 D5:2',
          'C6:2 A5:2 F5:2 E5 F5',
          'G#5:6 -:2',
          'A5:2 C6:2 E6:2 D6 C6',
          'D6:2 B5:2 G5:2 A5 B5',
          'C6:2 A5 F5 E5:2 D5:2',
          'E5:4 B4:2 -:2',
        ),
      },
      arp: {
        voice: 'pluck',
        gain: 0.06,
        notes: line(
          ...every(2, 'A3 E4 A4 E4 C5 E4 A4 E4 G3 D4 G4 D4 B4 D4 G4 D4 F3 C4 F4 C4 A4 C4 F4 C4 E3 B3 E4 B3 G#4 B3 E4 B3'),
        ),
      },
      bass: { voice: 'bass', gain: 0.1, notes: line(...every(2, 'A2:8 G2:8 F2:8 E2:8')) },
      tick: { voice: 'tick', gain: 0.07, notes: line(...every(8, 'x:4 x:4')) },
      tock: { voice: 'tock', gain: 0.07, notes: line(...every(8, '-:2 x:4 x:2')) },
    },
  },

  /** A pulse for when a question is live: quiet enough to read a clue over, steady enough to feel the clock. */
  tension: {
    bpm: 112,
    offbeat: 0.5,
    steps: 32,
    parts: {
      bass: {
        voice: 'bass',
        gain: 0.1,
        notes: line(...every(2, 'A2 A2 A2 A2 A2 A2 A2 A2'), 'F2 F2 F2 F2 F2 F2 F2 F2', 'G2 G2 G2 G2 E2 E2 E2 E2'),
      },
      arp: {
        voice: 'pluck',
        gain: 0.045,
        notes: line(...every(2, 'A4 - C5 - E5 - C5 -'), 'A4 - C5 - F5 - C5 -', 'B4 - D5 - G#4 - B4 -'),
      },
      hat: { voice: 'hat', gain: 0.03, notes: line(...every(4, '- x - x - x - x')) },
    },
  },
  /**
   * The answer to that pulse: the same tempo, but a top note that climbs a
   * semitone a bar, which is the oldest trick there is for winding a room up.
   */
  climb: {
    bpm: 112,
    offbeat: 0.5,
    steps: 32,
    parts: {
      bass: { voice: 'bass', gain: 0.1, notes: line(...['A2', 'A2', 'D2', 'E2'].map((r) => `${r}:2 ${r} ${r}:2 ${r} ${r}:2`)) },
      arp: { voice: 'pluck', gain: 0.065, notes: line(...['E5', 'F5', 'F#5', 'G#5'].map((n) => `${n} - - ${n} - - ${n} -`)) },
      tick: { voice: 'tick', gain: 0.035, notes: line(...every(4, 'x:2 x:2 x:2 x:2')) },
    },
  },
} satisfies Record<string, Song>;

type SongName = keyof typeof SONGS;

/**
 * The tunes take turns: each plays once through and hands over to the next on
 * its last beat, so a long evening never hears one loop on repeat. A list is
 * shared by the moods that use it, so going from lobby to backing keeps the
 * tune that is playing.
 */
const LOBBY: SongName[] = ['theme', 'bounce', 'samba'];
const THINK: SongName[] = ['think', 'musicBox'];
const TENSION: SongName[] = ['tension', 'climb'];

/** Which tunes each mood plays, how loud, and with which instruments (all of them unless listed). */
const MOODS: Record<Mood, { songs: SongName[]; level: number; parts?: string[] }> = {
  theme: { songs: LOBBY, level: 1 },
  // The tune taken out, to talk over while a clue is chosen. Every lobby tune names its parts to match.
  bed: { songs: LOBBY, level: 0.6, parts: ['bass', 'comp', 'hat'] },
  think: { songs: THINK, level: 1.25 },
  tension: { songs: TENSION, level: 0.7 },
};

/** The tune each list last played, so the next time it starts it starts on a different one. */
const turns = new Map<SongName[], number>();

/** What the room should be hearing at this point in the game, or null for silence. */
export function moodFor(pub: PublicView): Mood | null {
  if (!pub.music || pub.paused) return null;
  if (pub.phase !== 'round') return 'theme';
  const round = pub.round;
  if (!round) return null;
  if (round.stage === 'intro') return 'theme';
  // A clue with its own sound or video is never played over.
  const hasSound = (media: { kind: string } | null) => media !== null && media.kind !== 'image';
  switch (round.mode) {
    case 'trivia': {
      const clue = round.clue;
      if (round.stage !== 'clue' || !clue) return 'bed';
      // Silence once somebody has buzzed in, and while the answer is on screen.
      return (clue.stage === 'open' || clue.stage === 'wager') && !hasSound(clue.media) ? 'tension' : null;
    }
    case 'final':
      if (round.stage === 'wager') return 'tension';
      return round.stage === 'answering' && !hasSound(round.media) ? 'think' : null;
    case 'fastMoney':
      if (round.stage === 'ready') return 'bed';
      return round.stage === 'answering' ? 'tension' : null;
  }
}

// ---------------------------------------------------------------- sequencer

interface Scheduled {
  /** Seconds from the start of the loop. */
  at: number;
  dur: number;
  part: string;
  freqs: number[];
}

/**
 * How long a note actually holds: a small, fixed breath before the next one, so
 * short notes stay crisp without a long held one leaving a hole as it ends.
 */
const gate = (seconds: number) => seconds - Math.min(seconds * 0.08, 0.03);

/** A song's notes in the order they sound, timed in seconds. */
function timeline(song: Song): { events: Scheduled[]; length: number } {
  const beat = 60 / song.bpm;
  const timeOf = (step: number) => (Math.floor(step / 2) + (step % 2 ? song.offbeat : 0)) * beat;
  const events = Object.entries(song.parts)
    .flatMap(([part, p]) => p.notes.map((n) => ({ at: timeOf(n.step), dur: gate(timeOf(n.step + n.steps) - timeOf(n.step)), part, freqs: n.freqs })))
    .sort((a, b) => a.at - b.at);
  return { events, length: timeOf(song.steps) };
}

/** Sound one event of a song at an absolute time. */
function sound(c: BaseAudioContext, outs: Record<string, AudioNode>, song: Song, event: Scheduled, t: number) {
  const part = song.parts[event.part];
  for (const freq of event.freqs) (VOICES[part.voice] as Voice)(c, outs[event.part], t, event.dur, freq, part.gain);
}

/**
 * How loud music is next to the sound effects, which share its output. The
 * desk's compressor adds about 5.5 dB of make-up gain, which this takes back
 * out, so the music sits where it always has under the effects.
 */
const MUSIC_LEVEL = 0.27;

/** A short, dark room: decaying noise, smoothed so that the tail is warm rather than hissy. */
function room(c: BaseAudioContext) {
  const seconds = 1.8;
  const predelay = Math.floor(0.015 * c.sampleRate);
  const length = Math.floor(seconds * c.sampleRate);
  const buffer = c.createBuffer(2, length, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let smooth = 0;
    for (let i = predelay; i < length; i++) {
      smooth += (Math.random() * 2 - 1 - smooth) * 0.25;
      data[i] = smooth * Math.exp((-6.9 * (i - predelay)) / (length - predelay));
    }
  }
  const node = c.createConvolver();
  node.buffer = buffer;
  return node;
}

/**
 * The desk every tune is mixed through, so that seven tunes sound like one
 * soundtrack. A low cut takes out rumble a TV speaker cannot play, a gentle
 * compressor evens out tunes written at different densities, and a little
 * shared room puts them all in the same space and lets the last notes of one
 * tune ring on over the first of the next. Its output is the fader that the
 * sound effects duck.
 */
export function mixDesk(c: BaseAudioContext, out: AudioNode) {
  const input = c.createGain();
  const lowCut = c.createBiquadFilter();
  lowCut.type = 'highpass';
  lowCut.frequency.value = 40;
  const glue = c.createDynamicsCompressor();
  glue.threshold.value = -20;
  glue.knee.value = 10;
  glue.ratio.value = 2.5;
  glue.attack.value = 0.015;
  glue.release.value = 0.25;
  const wet = c.createGain();
  wet.gain.value = ROOM;
  const level = c.createGain();
  level.gain.value = MUSIC_LEVEL;
  input.connect(lowCut).connect(glue).connect(level);
  glue.connect(room(c)).connect(wet).connect(level);
  level.connect(out);
  return { input, level };
}

/** How much room is mixed in under the dry music. */
const ROOM = 0.18;

/**
 * How long the music takes to get out of the way: quickly when somebody buzzes
 * in, and over a beat or so when one tune takes over from another or a tune
 * drops to a backing. Each is the time constant of an exponential fade.
 */
const FADE = { toSilence: 0.07, toTune: 0.15, change: 0.3 };
/** A tune taking over waits this long, until the last one has gone, and comes in on its downbeat. */
const HANDOVER = 0.35;
/** How far ahead of the clock notes are committed, and how often the queue is topped up. */
const LOOKAHEAD = 0.25;
const TICK_MS = 50;

interface Playing {
  songs: SongName[];
  index: number;
  song: Song;
  events: Scheduled[];
  length: number;
  bus: GainNode;
  parts: Record<string, GainNode>;
  /** The audio-clock time the current pass of the loop began, once it has. */
  loopStart: number | null;
  /** How long after the first pump the first downbeat falls. */
  lead: number;
  cursor: number;
}

let mood: Mood | null = null;
let playing: Playing | null = null;
let desk: ReturnType<typeof mixDesk> | null = null;
let timer: number | undefined;

function pump() {
  const graph = audioGraph();
  if (!graph || !playing || graph.ctx.state !== 'running') return;
  const now = graph.ctx.currentTime;
  playing.loopStart ??= now + playing.lead;
  for (;;) {
    const event = playing.events[playing.cursor];
    const t = playing.loopStart + event.at;
    if (t > now + LOOKAHEAD) return;
    // A note the clock has already passed (a throttled background tab) is dropped rather than played late.
    if (t >= now) sound(graph.ctx, playing.parts, playing.song, event, t);
    if (++playing.cursor === playing.events.length) {
      playing.cursor = 0;
      playing.loopStart += playing.length;
      if (playing.songs.length > 1) {
        // The last notes of the old tune are already queued on its parts; let them ring out first.
        const old = Object.values(playing.parts);
        window.setTimeout(() => old.forEach((node) => node.disconnect()), 5000);
        playing.index = (playing.index + 1) % playing.songs.length;
        turns.set(playing.songs, playing.index);
        Object.assign(playing, prepare(playing.songs[playing.index], playing.bus));
      }
    }
  }
}

/** Whether the current mood wants this part heard. */
function audible(part: string) {
  const only = mood && MOODS[mood].parts;
  return !only || only.includes(part);
}

/** A tune ready to play into a bus, with a fader for each of its parts. */
function prepare(name: SongName, bus: GainNode) {
  const song: Song = SONGS[name];
  const parts: Record<string, GainNode> = {};
  for (const part of Object.keys(song.parts)) {
    parts[part] = bus.context.createGain();
    parts[part].gain.value = audible(part) ? 1 : 0;
    parts[part].connect(bus);
  }
  return { song, ...timeline(song), parts };
}

function stop(now: number, fade: number) {
  if (!playing) return;
  const { bus } = playing;
  bus.gain.cancelScheduledValues(now);
  bus.gain.setTargetAtTime(0, now, fade);
  window.setTimeout(() => bus.disconnect(), 1500);
  playing = null;
}

/** Play the music for a mood, or none. Changing between moods of the same tune never restarts it. */
export function setMusic(next: Mood | null) {
  const graph = audioGraph();
  // Nothing can play until the screen has been clicked once; the caller asks again when it has.
  if (!graph) next = null;
  if (next === mood) return;
  mood = next;
  if (!graph) return;
  const { ctx, out } = graph;
  const now = ctx.currentTime;
  const target = next ? MOODS[next] : null;
  const replacing = !!playing && (!target || target.songs !== playing.songs);
  if (replacing) stop(now, target ? FADE.toTune : FADE.toSilence);
  if (!target) {
    window.clearInterval(timer);
    timer = undefined;
    return;
  }
  desk ??= mixDesk(ctx, out);
  if (!playing) {
    // A new tune starts on its downbeat at full level, rather than fading up through its first bar.
    const bus = ctx.createGain();
    bus.gain.value = target.level;
    bus.connect(desk.input);
    const { songs } = target;
    const index = ((turns.get(songs) ?? -1) + 1) % songs.length;
    turns.set(songs, index);
    playing = { songs, index, bus, ...prepare(songs[index], bus), loopStart: null, lead: replacing ? HANDOVER : 0.06, cursor: 0 };
  } else {
    // The same tune going to or from a backing: a slow move on the faders, like a mix engineer's.
    for (const [name, node] of Object.entries(playing.parts)) node.gain.setTargetAtTime(audible(name) ? 1 : 0, now, FADE.change);
    playing.bus.gain.setTargetAtTime(target.level, now, FADE.change);
  }
  timer ??= window.setInterval(pump, TICK_MS);
  pump();
}

/** How much of the music is left under a fanfare or one of the host's sound effects: enough to know it is still there. */
const DUCKED = 0.12;

/** Pull the music right back for as long as a fanfare or one of the host's sound effects lasts. */
export function duckMusic(effect: SoundName) {
  const graph = audioGraph();
  const seconds = LONG_SOUNDS[effect];
  if (!graph || !desk || !seconds) return;
  const now = graph.ctx.currentTime;
  const { gain } = desk.level;
  gain.cancelScheduledValues(now);
  gain.setTargetAtTime(MUSIC_LEVEL * DUCKED, now, 0.03);
  gain.setTargetAtTime(MUSIC_LEVEL, now + seconds, 0.3);
}
