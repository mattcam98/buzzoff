/** Derived statistics and the permanent record of a finished game. */
import type { Avatar, GameState, PlayerStats } from './state';

/** Mean registered buzz time, or null if the player never buzzed. */
export const averageBuzzMs = (s: PlayerStats) => (s.buzzes ? s.buzzMsTotal / s.buzzes : null);

/** Share of judged answers that were correct (0–1), or null if none were judged. */
export const accuracy = (s: PlayerStats) => (s.correct + s.incorrect ? s.correct / (s.correct + s.incorrect) : null);

export interface ResultPlayer {
  /**
   * Who was in this seat, as an id that stays the same from game to game whatever name they pick
   * (see leaderboard.ts). Absent for games played before players were recognised, and for a phone
   * that kept no cookie.
   */
  profileId?: string;
  name: string;
  avatar: Avatar;
  score: number;
  team: string | null;
  eliminated: boolean;
  champion: boolean;
  stats: PlayerStats;
}

/** One question as it went on the night: what the next tune-up of a pack needs to know. */
export interface ResultQuestion {
  category: string;
  /** Null for the written final, which has no price. */
  value: number | null;
  answer: string;
  /** Who got it right: one name on a board, any number in the final. */
  right: string[];
  /** How many wrong answers it drew. */
  wrong: number;
}

/** One survey question and what each contestant typed, so an answer the matcher missed can be found and added to the pack. */
export interface ResultSurvey {
  question: string;
  responses: { name: string; text: string; points: number }[];
}

export interface GameResult {
  id: string;
  code: string;
  name: string;
  packTitles: string[];
  startedAt: number;
  finishedAt: number;
  rounds: string[];
  players: ResultPlayer[];
  teams: { name: string; score: number }[] | null;
  /** Every question that was played, in board order. Absent from games recorded before this was kept. */
  questions?: ResultQuestion[];
  surveys?: ResultSurvey[];
}

/** `profiles` maps a seat (player id) to the returning player sitting in it, where the server knows. */
export function buildResult(g: GameState, id: string, profiles: Record<string, string> = {}): GameResult {
  const players = g.order
    .map((pid) => g.players[pid])
    .map((p): ResultPlayer => ({
      ...(profiles[p.id] ? { profileId: profiles[p.id] } : {}),
      name: p.name,
      avatar: p.avatar,
      score: p.score,
      team: p.teamId !== null ? (g.teamNames[p.teamId] ?? null) : null,
      eliminated: p.eliminated,
      champion: g.champions?.includes(p.id) ?? false,
      stats: g.stats[p.id],
    }))
    .sort((a, b) => Number(b.champion) - Number(a.champion) || b.score - a.score);
  const nameOf = (pid: string) => g.players[pid]?.name ?? 'Someone who left';
  const questions = g.rounds.flatMap((r): ResultQuestion[] => {
    if (r.mode === 'trivia') {
      return r.board.flatMap((cat) =>
        cat.clues.filter((c) => c.used).map((c) => ({ category: cat.title, value: c.value, answer: c.answer, right: c.winnerId ? [nameOf(c.winnerId)] : [], wrong: c.misses ?? 0 })),
      );
    }
    if (r.mode !== 'final') return [];
    const judged = Object.entries(r.results);
    if (!judged.length) return [];
    return [{ category: r.category, value: null, answer: r.clue.answer, right: judged.filter(([, x]) => x.correct).map(([pid]) => nameOf(pid)), wrong: judged.filter(([, x]) => !x.correct).length }];
  });
  const surveys = g.rounds.flatMap((r): ResultSurvey[] =>
    r.mode === 'fastMoney' && r.turns.length
      ? r.surveys.map((s, q) => ({
          question: s.question,
          responses: r.turns.flat().map((pid) => ({ name: nameOf(pid), text: r.responses[pid]?.[q]?.text ?? '', points: r.responses[pid]?.[q]?.points ?? 0 })),
        }))
      : [],
  );
  return {
    id,
    code: g.code,
    name: g.rules.name,
    packTitles: g.packTitles,
    startedAt: g.startedAt ?? g.createdAt,
    finishedAt: g.finishedAt ?? g.createdAt,
    rounds: g.rounds.map((r) => r.def.title),
    players,
    teams: g.rules.teams.enabled
      ? g.teamNames.map((name, i) => ({
          name,
          score: g.order.map((pid) => g.players[pid]).filter((p) => p.teamId === i).reduce((n, p) => n + p.score, 0),
        }))
      : null,
    ...(questions.length ? { questions } : {}),
    ...(surveys.length ? { surveys } : {}),
  };
}
