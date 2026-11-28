/**
 * The top-level game: lobby, round sequencing, scores, pause and finish.
 * Everything specific to a mode is delegated to its module.
 *
 *   lobby ──start──▶ round(intro ▸ play ▸ done) ──▶ standings ──next──▶ round … ──▶ finished
 *
 * Every entry point takes the current state and returns a new one; the input
 * is never mutated, so the caller can keep old states around for undo.
 */
import type { BuzzAck, HostAction, PlayerAction } from '../actions';
import type { Category, Clue, Survey } from '../content';
import type { GameMode, GameRules, TriviaRoundDef } from '../rules';
import {
  canStart, emptyStats, nameKey, notReady, type Avatar, type BoardCategory, type FinalRound, type GameEvent, type GameState, type Player, type RoundState,
} from '../state';
import type { HostView, PlayerView, PublicView, RoundPublic, RoundSecret, TeamView } from '../views';
import { activePlayers, fail, playersOf, ranked, requirePlayer, type Ctx, type Mode } from './core';
import { fastMoney } from './fastMoney';
import { final } from './final';
import { trivia } from './trivia';

/** The mode registry. Adding a mode means adding one entry here. */
const MODES: Record<GameMode, Mode<any, RoundPublic, RoundSecret>> = { trivia, fastMoney, final };
const modeOf = (r: RoundState): Mode<RoundState, RoundPublic, RoundSecret> => MODES[r.mode];

const currentRound = (g: GameState): RoundState | null => (g.phase === 'round' ? (g.rounds[g.roundIndex] ?? null) : null);

export type Env = Omit<Ctx, 'events'>;
export interface Outcome {
  state: GameState;
  events: GameEvent[];
}

// ---------------------------------------------------------------- assembly

export interface ContentPool {
  categories: Category[];
  surveys: Survey[];
}
/** Per round: the category or survey ids to use, or null to draw at random. */
export type Picks = (string[] | null)[];
/**
 * When each category, clue and survey was last played. Categories and surveys are known by id, a
 * clue by `clueKey`. Anything missing has never been played.
 */
export type Played = Record<string, number>;
/** How a clue is known in the record of what has been played: its own id only tells it apart within its category. */
export const clueKey = (categoryId: string, clueId: string) => `${categoryId}/${clueId}`;

function shuffle<T>(items: T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Content in the order it should be dealt: whatever has never been played first, at random, then
 * the rest, longest rested first. So one game does not ask what the last one asked, and a pack
 * that has been played right through starts again with what the room saw longest ago.
 */
function freshest<T extends { id: string }>(items: T[], played: Played, rand: () => number, key = (item: T) => item.id): T[] {
  return shuffle(items, rand).sort((a, b) => (played[key(a)] ?? 0) - (played[key(b)] ?? 0));
}

/**
 * The clues a category puts on a board of `rows` rows. A category is a pool and may hold several
 * clues at the same value: a board takes one of each, the freshest, for the lowest values there are.
 * A category with fewer different values than the board has rows makes the rest up from what is left.
 */
function pickClues(cat: Category, rows: number, played: Played, rand: () => number): Clue[] {
  const byValue = new Map<number, Clue[]>();
  for (const clue of freshest(cat.clues, played, rand, (c) => clueKey(cat.id, c.id))) byValue.set(clue.value, [...(byValue.get(clue.value) ?? []), clue]);
  const values = [...byValue.keys()].sort((a, b) => a - b);
  const chosen = values.slice(0, rows).map((value) => byValue.get(value)![0]);
  const spare = cat.clues.filter((clue) => !chosen.includes(clue)).sort((a, b) => a.value - b.value);
  return [...chosen, ...spare.slice(0, Math.max(0, rows - chosen.length))].sort((a, b) => a.value - b.value);
}

/**
 * Take `count` items for one round: explicit picks first, then the freshest of
 * whatever is neither used nor reserved by another round's picks.
 */
function draw<T extends { id: string }>(
  all: T[], used: Set<string>, reserved: Set<string>, picked: string[] | null, count: number, what: string, rand: () => number, played: Played,
): T[] {
  const chosen: T[] = [];
  for (const id of picked ?? []) {
    const item = all.find((x) => x.id === id) ?? fail('content', `A selected ${what} no longer exists`);
    if (used.has(id)) fail('content', `The same ${what} was selected for two rounds`);
    used.add(id);
    chosen.push(item);
  }
  if (chosen.length > count) fail('content', `Too many ${what} selections for one round`);
  for (const item of freshest(all.filter((x) => !used.has(x.id) && !reserved.has(x.id)), played, rand)) {
    if (chosen.length === count) break;
    // The same pack chosen twice offers everything twice.
    if (used.has(item.id)) continue;
    used.add(item.id);
    chosen.push(item);
  }
  if (chosen.length < count) {
    fail('content', `These rules need more content than the selected packs have (short by ${count - chosen.length} ${what})`);
  }
  return chosen;
}

/** The categories a game could still swap in: nothing already dealt to any of its rounds, played or still to come, is dealt again. */
export function spareCategories(g: GameState, categories: Category[]): Category[] {
  const inUse = new Set(g.rounds.flatMap((r) => (r.mode === 'trivia' ? r.board.flatMap((c) => [c.id, c.title]) : r.mode === 'final' ? [r.categoryId, r.category] : [])));
  return categories.filter((c) => !inUse.has(c.id) && !inUse.has(c.title));
}

/** One column of a board: a pack category cut down to the round's size and priced by its multiplier. */
function boardCategory(cat: Category, def: TriviaRoundDef, played: Played, rand: () => number): BoardCategory {
  return {
    id: cat.id,
    title: cat.title,
    blurb: cat.blurb,
    singleAttempt: cat.singleAttempt ?? false,
    clues: pickClues(cat, def.cluesPerCategory, played, rand).map((c) => ({
      id: c.id, value: c.value * def.valueMultiplier, question: c.question, answer: c.answer, accept: c.accept,
      notes: c.notes, media: c.media, difficulty: c.difficulty, wager: false, used: false, winnerId: null,
    })),
  };
}

/** The written final asks a hardest clue of its category: the freshest of those at its top value. */
function finalQuestion(cat: Category, played: Played, rand: () => number): Pick<FinalRound, 'category' | 'categoryId' | 'clue'> {
  const top = Math.max(...cat.clues.map((c) => c.value));
  const [hardest] = freshest(cat.clues.filter((c) => c.value === top), played, rand, (c) => clueKey(cat.id, c.id));
  return {
    category: cat.title,
    categoryId: cat.id,
    clue: { id: hardest.id, question: hardest.question, answer: hardest.answer, accept: hardest.accept, notes: hardest.notes, media: hardest.media },
  };
}

/**
 * Turn rules plus a pool of content into ready-to-play rounds. Content is copied in, so later pack edits never affect a game.
 * Given what has been played before, a round the host did not hand-pick is dealt what has rested longest.
 */
export function assembleRounds(rules: GameRules, pool: ContentPool, picks: Picks | undefined, rand: () => number, played: Played = {}): RoundState[] {
  const usedCategories = new Set<string>();
  const usedSurveys = new Set<string>();
  const reserved = new Set((picks ?? []).flatMap((p) => p ?? []));

  return rules.rounds.map((def, i): RoundState => {
    const picked = picks?.[i] ?? null;
    if (def.mode === 'trivia') {
      const categories = draw(pool.categories, usedCategories, reserved, picked, def.categories, 'category', rand, played);
      const board = categories.map((cat) => boardCategory(cat, def, played, rand));
      // Wagers hide below the top row so the opening clue is never one.
      const slots = board.flatMap((cat, c) => cat.clues.map((_, k) => ({ c, k }))).filter((s) => s.k > 0 || def.cluesPerCategory === 1);
      for (const s of shuffle(slots, rand).slice(0, def.wagers)) board[s.c].clues[s.k].wager = true;
      return { mode: 'trivia', def, stage: 'intro', board, controlId: null, roll: null, clue: null };
    }
    if (def.mode === 'final') {
      const [cat] = draw(pool.categories, usedCategories, reserved, picked, 1, 'category', rand, played);
      return {
        mode: 'final', def, stage: 'intro', ...finalQuestion(cat, played, rand),
        players: [], wagers: {}, answers: {}, deadline: null, timerMs: null, order: [], shown: 0, results: {},
      };
    }
    const surveys = draw(pool.surveys, usedSurveys, reserved, picked, def.questions, 'survey question', rand, played);
    return {
      mode: 'fastMoney', def, stage: 'intro', surveys, turns: [], turn: 0, deadline: null, timerMs: null,
      responses: {}, finished: [], revealStep: 0, outcome: null,
    };
  });
}

export function createGame(o: { code: string; rules: GameRules; rounds: RoundState[]; packTitles: string[]; packIds?: string[]; now: number }): GameState {
  return {
    v: 1, code: o.code, createdAt: o.now, seq: 0, rules: o.rules, packTitles: o.packTitles, packIds: o.packIds,
    phase: 'lobby', paused: false, pausedAt: null, lobbyLocked: false, music: true, roundIndex: 0, rounds: o.rounds,
    players: {}, order: [], teamNames: [...o.rules.teams.names], stats: {}, lastEliminated: [], champions: null, finishedAt: null,
  };
}

/**
 * What a game has put in front of the room, as it is known in the record of what has been played:
 * a board category once one of its clues has been played, and each of those clues; the final's
 * category and question once it has been asked; and the surveys once Fast Money has begun. What was
 * dealt but never reached is still fresh. A category the host swapped out rests like one that was
 * played (its clues do not): left fresh, the ones a room turns down would be dealt first every game.
 */
export function playedContent(g: GameState): string[] {
  const ids = g.rounds.flatMap((r) => {
    if (r.mode === 'trivia') {
      return r.board.flatMap((cat) => {
        const used = cat.clues.filter((clue) => clue.used);
        return used.length && cat.id ? [cat.id, ...used.map((clue) => clue.id && clueKey(cat.id!, clue.id))] : [];
      });
    }
    // The question goes up once every wager is in.
    if (r.mode === 'final') {
      const asked = r.players.length > 0 && r.players.every((id) => r.wagers[id] !== undefined);
      return asked && r.categoryId ? [r.categoryId, r.clue.id && clueKey(r.categoryId, r.clue.id)] : [];
    }
    return r.turns.length ? r.surveys.map((s) => s.id) : [];
  });
  return [...new Set([...ids, ...(g.passed ?? [])].filter((id): id is string => !!id))];
}

// ---------------------------------------------------------------- transitions

function run(state: GameState, env: Env, fn: (g: GameState, ctx: Ctx) => void): Outcome {
  const g: GameState = JSON.parse(JSON.stringify(state));
  const ctx: Ctx = { ...env, events: [] };
  fn(g, ctx);
  // A mode signals completion by reaching its `done` stage.
  if (currentRound(g)?.stage === 'done') endRound(g, ctx);
  g.seq += 1;
  return { state: g, events: ctx.events };
}

function finishGame(g: GameState, ctx: Ctx): void {
  const round = currentRound(g);
  if (round) modeOf(round).interrupt(round);
  g.phase = 'finished';
  g.paused = false;
  g.pausedAt = null;
  g.finishedAt = ctx.now;
  // A decider may have named the winners already. If none of them is still in the game, the scores decide.
  if (!g.champions?.length) g.champions = leaders(g);
  ctx.events.push({ type: 'game.finished' });
}

/** Who wins on the scores as they stand: everyone on the leading team, or whoever has the top score. */
function leaders(g: GameState): string[] {
  const teams = teamViews(g)?.filter((t) => t.playerIds.length);
  if (teams?.length) {
    const best = Math.max(...teams.map((t) => t.score));
    return teams.filter((t) => t.score === best).flatMap((t) => t.playerIds);
  }
  const players = activePlayers(g);
  const best = Math.max(...players.map((p) => p.score));
  return players.filter((p) => p.score === best).map((p) => p.id);
}

/** A score put right after the end can change who won, unless a decider settled that outright. */
function recrown(g: GameState): void {
  if (g.phase !== 'finished') return;
  const last = g.rounds.at(-1);
  if (last?.mode === 'fastMoney' && last.def.stakes === 'decider' && last.outcome?.winners.some((id) => g.players[id])) return;
  g.champions = leaders(g);
}

function endRound(g: GameState, ctx: Ctx): void {
  const round = g.rounds[g.roundIndex];
  modeOf(round).interrupt(round);
  round.stage = 'done';
  g.lastEliminated = [];
  if (round.mode === 'trivia' && round.def.eliminateLowest > 0) {
    const standing = ranked(activePlayers(g));
    // Always leave at least two players in the game.
    const cut = Math.min(round.def.eliminateLowest, Math.max(0, standing.length - 2));
    for (const p of cut ? standing.slice(-cut) : []) {
      g.players[p.id].eliminated = true;
      g.lastEliminated.push(p.id);
    }
  }
  ctx.events.push({ type: 'round.ended', index: g.roundIndex });
  if (g.roundIndex >= g.rounds.length - 1) finishGame(g, ctx);
  else g.phase = 'standings';
}

function removePlayer(g: GameState, id: string): void {
  requirePlayer(g, id);
  for (const r of g.rounds) modeOf(r).playerRemoved(g, r, id);
  delete g.players[id];
  delete g.stats[id];
  g.order = g.order.filter((x) => x !== id);
  g.lastEliminated = g.lastEliminated.filter((x) => x !== id);
  if (g.champions) g.champions = g.champions.filter((x) => x !== id);
}

export const findPlayerByName = (g: GameState, name: string): Player | undefined =>
  playersOf(g).find((p) => nameKey(p.name) === nameKey(name));
const nameTaken = (g: GameState, name: string, exceptId?: string) =>
  playersOf(g).some((p) => p.id !== exceptId && nameKey(p.name) === nameKey(name));

function smallestTeam(g: GameState): number {
  const sizes = g.teamNames.map((_, i) => playersOf(g).filter((p) => p.teamId === i).length);
  return sizes.indexOf(Math.min(...sizes));
}

export function applyHost(state: GameState, action: HostAction, env: Env): Outcome {
  return run(state, env, (g, ctx) => {
    const round = currentRound(g);
    switch (action.t) {
      case 'start': {
        if (g.phase !== 'lobby') fail('bad_stage', 'The game has already started');
        if (!g.order.length) fail('no_players', 'Wait for at least one player to join');
        const waiting = notReady(playersOf(g));
        if (waiting.length) {
          const who = waiting.length > 3 ? `${waiting.length} players` : new Intl.ListFormat('en').format(waiting.map((p) => p.name));
          fail('not_ready', `Waiting for ${who} to tap ready`);
        }
        if (!canStart(playersOf(g))) fail('not_ready', 'Nobody has tapped ready yet');
        g.phase = 'round';
        g.roundIndex = 0;
        g.startedAt = ctx.now;
        ctx.events.push({ type: 'game.started' }, { type: 'round.intro', index: 0 });
        return;
      }
      case 'lobby.lock':
        g.lobbyLocked = action.locked;
        return;
      case 'pause': {
        if (g.phase === 'finished' || g.paused === action.paused) return;
        if (action.paused) {
          g.paused = true;
          g.pausedAt = ctx.now;
          if (round) modeOf(round).interrupt(round);
        } else {
          if (round) modeOf(round).shift(round, ctx.now - (g.pausedAt ?? ctx.now));
          g.paused = false;
          g.pausedAt = null;
          if (round) modeOf(round).resume(g, round, ctx);
        }
        ctx.events.push({ type: 'paused', paused: g.paused });
        return;
      }
      case 'cue':
        ctx.events.push({ type: 'cue', name: action.name });
        return;
      case 'music':
        g.music = action.on;
        return;
      case 'player.kick':
        removePlayer(g, action.id);
        return;
      case 'player.rename':
        if (nameTaken(g, action.name, action.id)) fail('name_taken', 'Another player already has that name');
        requirePlayer(g, action.id).name = action.name;
        return;
      case 'player.team':
        if (action.teamId !== null && !g.teamNames[action.teamId]) fail('no_team', 'No such team');
        requirePlayer(g, action.id).teamId = action.teamId;
        return;
      case 'player.eliminate': {
        const p = requirePlayer(g, action.id);
        p.eliminated = action.eliminated;
        if (!action.eliminated) g.lastEliminated = g.lastEliminated.filter((id) => id !== p.id);
        return;
      }
      case 'team.rename':
        if (!g.teamNames[action.teamId]) fail('no_team', 'No such team');
        g.teamNames[action.teamId] = action.name;
        return;
      case 'teams.shuffle': {
        if (!g.rules.teams.enabled) fail('no_teams', 'Teams are not enabled for this game');
        shuffle(g.order, ctx.rand).forEach((id, i) => (g.players[id].teamId = i % g.teamNames.length));
        return;
      }
      case 'score.adjust':
        requirePlayer(g, action.id).score += action.delta;
        recrown(g);
        return;
      case 'score.set':
        requirePlayer(g, action.id).score = action.score;
        recrown(g);
        return;
      case 'game.end':
        if (g.phase === 'finished') fail('bad_stage', 'The game is already over');
        if (g.phase === 'lobby') fail('bad_stage', 'The game has not started yet');
        finishGame(g, ctx);
        return;
      case 'round.next':
        if (g.phase !== 'standings') fail('bad_stage', 'The round is still being played');
        g.roundIndex += 1;
        g.phase = 'round';
        g.lastEliminated = [];
        // A decider only settles the game if nothing is played after it.
        g.champions = null;
        ctx.events.push({ type: 'round.intro', index: g.roundIndex });
        return;
      case 'undo':
      case 'claim.resolve':
        // Handled by the room, which owns history and player credentials.
        return fail('unsupported', 'Not a game action');
    }

    if (!round) return fail('bad_stage', 'No round is in play');
    if (g.paused) fail('paused', 'Resume the game first');
    const mode = modeOf(round);
    switch (action.t) {
      case 'round.begin':
        if (round.stage !== 'intro') fail('bad_stage', 'The round has already begun');
        mode.begin(g, round, ctx);
        ctx.events.push({ type: 'round.started', index: g.roundIndex });
        return;
      case 'round.end':
        endRound(g, ctx);
        return;
      case 'timer.extend': {
        const t = mode.timer(round);
        if (!t || t.deadline === null) return fail('no_timer', 'No timer is running');
        t.deadline += action.sec * 1000;
        t.timerMs = (t.timerMs ?? 0) + action.sec * 1000;
        return;
      }
      case 'timer.stop': {
        const t = mode.timer(round);
        if (!t || t.deadline === null) return fail('no_timer', 'No timer is running');
        t.deadline = null;
        t.timerMs = null;
        return;
      }
      default:
        if (!mode.host(g, round, action, ctx)) fail('bad_stage', 'That’s not possible in this round');
    }
  });
}

export function applyPlayer(state: GameState, playerId: string, action: PlayerAction, env: Env): Outcome {
  return run(state, env, (g, ctx) => {
    const player = requirePlayer(g, playerId);
    switch (action.t) {
      case 'ready':
        player.ready = action.ready;
        return;
      case 'profile':
        if (g.phase !== 'lobby') fail('bad_stage', 'Names are locked once the game starts');
        if (nameTaken(g, action.name, playerId)) fail('name_taken', 'Someone already has that name');
        player.name = action.name;
        player.avatar = action.avatar;
        return;
      case 'team':
        if (g.phase !== 'lobby' || !g.rules.teams.enabled) fail('bad_stage', 'Teams cannot be changed now');
        if (!g.teamNames[action.teamId]) fail('no_team', 'No such team');
        player.teamId = action.teamId;
        return;
    }
    const round = currentRound(g);
    if (!round) return fail('bad_stage', 'Nothing to do right now');
    if (g.paused) fail('paused', 'The game is paused');
    if (player.eliminated) fail('eliminated', 'You’ve been eliminated');
    if (!modeOf(round).player(g, round, playerId, action, ctx)) fail('bad_stage', 'That’s not possible right now');
  });
}

/** Register a buzz. Returns the unchanged state when the buzz had no effect. */
export function applyBuzz(state: GameState, playerId: string, env: Env): Outcome & { ack: BuzzAck } {
  const round = currentRound(state);
  const mode = round ? modeOf(round) : null;
  if (!round || !mode?.buzz || state.paused) return { state, events: [], ack: { status: 'closed' } };
  // A buzz that will not count is turned away before the state is copied: copying is most of the
  // work, and a late or repeated buzz must not hold up the timestamp of the one behind it.
  const refused = mode.buzzRefused?.(state, round, playerId, env.now);
  if (refused) return { state, events: [], ack: { status: refused } };
  let ack: BuzzAck = { status: 'closed' };
  let changed = false;
  const out = run(state, env, (g, ctx) => {
    ({ ack, changed } = mode.buzz!(g, g.rounds[g.roundIndex], playerId, ctx));
  });
  return changed ? { ...out, ack } : { state, events: [], ack };
}

export type SystemAction =
  | { t: 'join'; id: string; name: string; avatar: Avatar }
  | { t: 'presence'; id: string; connected: boolean }
  | { t: 'tick' }
  /** After a server restart: timers cannot be trusted, so the game resumes paused. */
  | { t: 'recover'; savedAt: number }
  /** Play again in the same room with the same players. */
  | { t: 'rematch'; rules: GameRules; rounds: RoundState[]; packTitles: string[]; packIds?: string[] }
  /** Swap one category of the round being introduced for another from the game's packs: the one picked, or the freshest, given what has been played. */
  | { t: 'reroll'; cat: number; categories: Category[]; played?: Played; pick?: string };

export function applySystem(state: GameState, action: SystemAction, env: Env): Outcome {
  return run(state, env, (g, ctx) => {
    const round = currentRound(g);
    switch (action.t) {
      case 'join': {
        if (g.phase === 'finished') fail('closed', 'That game has finished');
        if (g.phase !== 'lobby' && !g.rules.lateJoin) fail('closed', 'That game has already started');
        if (g.lobbyLocked) fail('closed', 'The host has locked the room');
        if (g.order.length >= g.rules.maxPlayers) fail('full', 'That game is full');
        if (nameTaken(g, action.name)) fail('name_taken', 'Someone already has that name');
        const player: Player = {
          id: action.id, name: action.name, avatar: action.avatar, score: 0,
          teamId: g.rules.teams.enabled ? smallestTeam(g) : null,
          ready: false, eliminated: false, connected: false, joinedAt: ctx.now,
        };
        g.players[player.id] = player;
        g.order.push(player.id);
        g.stats[player.id] = emptyStats();
        ctx.events.push({ type: 'player.joined', playerId: player.id });
        return;
      }
      case 'presence':
        if (g.players[action.id]) g.players[action.id].connected = action.connected;
        return;
      case 'tick':
        if (round && !g.paused) modeOf(round).tick(g, round, ctx);
        return;
      case 'recover':
        for (const p of playersOf(g)) p.connected = false;
        if (round && !g.paused) {
          modeOf(round).interrupt(round);
          g.paused = true;
          g.pausedAt = action.savedAt;
        }
        return;
      case 'reroll': {
        if (g.phase !== 'round' || !round || round.stage !== 'intro' || round.mode === 'fastMoney') {
          fail('bad_stage', 'A category can only be changed while its round is being introduced');
        }
        const spare = spareCategories(g, action.categories);
        if (!spare.length) fail('content', 'Every category in this game’s packs is already in play');
        // One the host has already swapped out of this game does not come back while there is another to offer, unless asked for by name.
        const passed = (g.passed ??= []);
        const wanted = spare.filter((c) => !passed.includes(c.id));
        const fresh = action.pick
          ? (spare.find((c) => c.id === action.pick) ?? fail('content', 'That category is already in this game, or no longer in its packs'))
          : freshest(wanted.length ? wanted : spare, action.played ?? {}, ctx.rand)[0];
        if (round.mode === 'trivia') {
          const old = round.board[action.cat] ?? fail('no_category', 'That category is not on this board');
          if (old.id) passed.push(old.id);
          const next = boardCategory(fresh, round.def, action.played ?? {}, ctx.rand);
          // A hidden wager stays in the row it was in, so the board has as many as before.
          old.clues.forEach((clue, k) => {
            if (clue.wager && next.clues.length) next.clues[Math.min(k, next.clues.length - 1)].wager = true;
          });
          round.board[action.cat] = next;
        } else {
          if (action.cat !== 0) fail('no_category', 'The final has only one category');
          if (round.categoryId) passed.push(round.categoryId);
          Object.assign(round, finalQuestion(fresh, action.played ?? {}, ctx.rand));
        }
        ctx.events.push({ type: 'category.changed', cat: action.cat });
        return;
      }
      case 'rematch':
        // A game in progress is never dealt over: it is finished, or ended, first.
        if (g.phase !== 'finished' && g.phase !== 'lobby') fail('bad_stage', 'Finish this game before starting the next one');
        if (g.order.length > action.rules.maxPlayers) {
          fail('full', `That format takes ${action.rules.maxPlayers} players, and ${g.order.length} are in the room`);
        }
        g.rules = action.rules;
        g.rounds = action.rounds;
        g.packTitles = action.packTitles;
        g.packIds = action.packIds;
        g.phase = 'lobby';
        g.paused = false;
        g.pausedAt = null;
        g.roundIndex = 0;
        g.lastEliminated = [];
        g.champions = null;
        g.startedAt = null;
        g.finishedAt = null;
        g.passed = [];
        g.teamNames = g.rules.teams.names.map((name, i) => g.teamNames[i] ?? name);
        for (const p of playersOf(g)) {
          p.score = 0;
          p.ready = false;
          p.eliminated = false;
          if (!g.rules.teams.enabled) p.teamId = null;
          else if (p.teamId === null || !g.teamNames[p.teamId]) p.teamId = smallestTeam(g);
          g.stats[p.id] = emptyStats();
        }
        ctx.events.push({ type: 'game.rematch' });
        return;
    }
  });
}

/** Restore an earlier snapshot while keeping today's roster and connection state. */
export function restoreSnapshot(current: GameState, snapshot: GameState, takenAt: number, now: number): GameState {
  const g: GameState = JSON.parse(JSON.stringify(snapshot));
  for (const id of Object.keys(g.players)) {
    const live = current.players[id];
    if (!live) {
      for (const r of g.rounds) modeOf(r).playerRemoved(g, r, id);
      delete g.players[id];
      delete g.stats[id];
    } else {
      Object.assign(g.players[id], { name: live.name, avatar: live.avatar, connected: live.connected, teamId: live.teamId });
    }
  }
  for (const id of current.order) {
    // Someone who joined after the snapshot keeps their seat, but not what they have scored since: that is being undone.
    if (!g.players[id]) {
      g.players[id] = { ...current.players[id], score: 0, eliminated: false };
      g.stats[id] = emptyStats();
    }
  }
  g.order = current.order.filter((id) => g.players[id]);
  g.lastEliminated = g.lastEliminated.filter((id) => g.players[id]);
  if (g.champions) g.champions = g.champions.filter((id) => g.players[id]);
  g.lobbyLocked = current.lobbyLocked;
  g.music = current.music;
  const round = currentRound(g);
  if (round) {
    // Timers keep whatever time they had left; open buzzers start afresh.
    modeOf(round).interrupt(round);
    modeOf(round).shift(round, now - (g.paused && g.pausedAt !== null ? g.pausedAt : takenAt));
  }
  // Pausing is not an undoable step, so the game stays as paused or as running as it is now.
  g.paused = current.paused;
  g.pausedAt = g.paused ? now : null;
  if (round && !g.paused) modeOf(round).resume(g, round, { now, events: [] });
  g.seq = current.seq + 1;
  return g;
}

/** The next server time at which a `tick` is due, or null. */
export function nextDeadline(g: GameState): number | null {
  const round = currentRound(g);
  if (!round || g.paused) return null;
  const times = modeOf(round).deadlines(round).filter((t): t is number => t !== null);
  return times.length ? Math.min(...times) : null;
}

// ---------------------------------------------------------------- views

function teamViews(g: GameState): TeamView[] | null {
  if (!g.rules.teams.enabled) return null;
  return g.teamNames.map((name, id) => {
    const members = playersOf(g).filter((p) => p.teamId === id);
    return { id, name, score: members.reduce((n, p) => n + p.score, 0), playerIds: members.map((p) => p.id) };
  });
}

export function publicView(g: GameState): PublicView {
  const round = currentRound(g);
  return {
    code: g.code,
    seq: g.seq,
    name: g.rules.name,
    packTitles: g.packTitles,
    phase: g.phase,
    paused: g.paused,
    pausedAt: g.pausedAt,
    lobbyLocked: g.lobbyLocked,
    music: g.music !== false,
    lateJoin: g.rules.lateJoin,
    players: playersOf(g).map(({ joinedAt: _joinedAt, ...p }) => p),
    teams: teamViews(g),
    roundIndex: g.roundIndex,
    rounds: g.rounds.map((r) => ({ title: r.def.title, mode: r.mode })),
    round: round ? modeOf(round).publicView(g, round) : null,
    eliminatedNow: g.lastEliminated,
    stats: g.phase === 'standings' || g.phase === 'finished' ? g.stats : null,
    champions: g.phase === 'finished' ? g.champions : null,
    buzzer: {
      arbitration: g.rules.buzzer.arbitration,
      rebuzz: g.rules.buzzer.rebuzz,
    },
  };
}

export function hostView(g: GameState): HostView {
  const round = currentRound(g);
  return { round: round ? modeOf(round).hostView(g, round) : null, stats: g.stats };
}

export function playerView(g: GameState, playerId: string): PlayerView {
  const round = currentRound(g);
  const base: PlayerView = {
    id: playerId,
    buzzer: { state: 'hidden', ms: null, deltaMs: null, rank: null },
    wager: null,
    fastMoney: null,
    final: null,
  };
  if (!round || g.paused || !g.players[playerId] || g.players[playerId].eliminated) return base;
  return { ...base, ...modeOf(round).playerView(g, round, playerId) };
}
