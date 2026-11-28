// The match engine: seats, lobby, turn timer, bot takeover, reconnection holds,
// host handling and results. It owns a pure rules GameState and knows nothing
// about Colyseus: the room forwards messages in and mirrors the state out.
// That keeps everything here testable with a fake clock.
//
// Seat model: every seat starts as a bot. A person who joins takes the lowest
// free (bot) seat. A seat has an `occupant` while a person owns it, even when
// a bot is playing for them (autopilot), so nobody else can take it:
//   - 2 timeouts in a row  -> autopilot (reason "timeout"); the person takes
//     control back by acting or sending `resume`
//   - dropped connection   -> autopilot (reason "disconnect") while the room
//     holds the seat for reconnection; `reconnect()` gives it back
//   - left / hold expired  -> `leave()`: the seat becomes a plain bot again.
//
// LAST CARD (owner, 2026-11-28): on your turn with 2 cards you press LAST CARD
// *before* playing ("armed"). Play down to one card armed -> "safe". Play down
// to one card without it -> "exposed": until your next move, anyone else may
// `catchLastCard` you and you take LAST_CARD_PENALTY cards. Bots declare (and
// now and then forget) by themselves, and catch an exposed seat after a short
// delay, so people have the first chance to catch.

import { chooseMove } from '../rules/bot.ts';
import {
  applyMove,
  createGame,
  handPoints,
  LAST_CARD_PENALTY,
  penaltyDraw,
  standings,
  type Color,
  type GameEvent,
  type GameState,
  type Move,
  type RejectReason,
  type Rng,
} from '../rules/uno.ts';
import type { OptionsPatch, RoomOptions } from '../lib/options.ts';
import { uniqueName } from '../lib/names.ts';
import type { Identity, LoggedMove, MatchDoc, MatchResult, PlayerResult } from '../types.ts';

export type Phase = 'lobby' | 'playing' | 'finished';

export const TIMEOUTS_BEFORE_AUTOPILOT = 2;

export interface Scheduler {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface Timing {
  /** A bot waits this long before moving (+ up to botJitterMs). */
  botDelayMs: number;
  botJitterMs: number;
  /** Extra wait before the next bot move after a person was skipped, so they see it happen. */
  hitPauseMs: number;
  /** A bot catches a player who forgot LAST CARD after this long (+ up to catchJitterMs). */
  catchDelayMs: number;
  catchJitterMs: number;
}

// Slow enough to follow on a phone: owner feedback 2026-11-28 (bots and auto-draws went by too fast).
export const DEFAULT_TIMING: Timing = {
  botDelayMs: 1500, botJitterMs: 600, hitPauseMs: 1500, catchDelayMs: 3000, catchJitterMs: 1500,
};

/** How often a plain bot forgets to press LAST CARD (a bot playing for a person never forgets). */
export const BOT_FORGET_CHANCE = 0.2;

/** LAST CARD state of a seat: armed = pressed this turn, safe = on one card after pressing, exposed = forgot. */
export type LastCall = 'armed' | 'safe' | 'exposed' | null;

export interface Seat {
  index: number;
  name: string;
  occupant: { clientId: string; identity: Identity } | null;
  connected: boolean;
  autopilot: boolean;
  autopilotReason: 'timeout' | 'disconnect' | null;
  /** Consecutive turns lost to the timer. */
  timeouts: number;
  /** Moves a bot made while this person owned the seat. */
  botTurns: number;
  lastCall: LastCall;
}

export interface MatchHooks {
  /** Anything visible changed: re-sync the room state. Called once per operation. */
  onChange(): void;
  /** Public play-by-play for animations and toasts. Never contains hidden cards. */
  onEvents(events: GameEvent[], meta: { seat: number; bot: boolean }): void;
  /** The game ended with a winner. */
  onFinished(result: MatchResult, doc: MatchDoc): void;
}

export interface MatchConfig {
  options: RoomOptions;
  roomCode: string;
  hooks: MatchHooks;
  scheduler?: Scheduler;
  rng?: Rng;
  now?: () => number;
  newId?: () => string;
  timing?: Partial<Timing>;
}

export type JoinResult = { ok: true; seat: number } | { ok: false; reason: 'full' | 'duplicate_user' };
export type ActionResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | RejectReason
        | 'not_playing' | 'not_seated' | 'not_host' | 'bad_phase' | 'autopilot'
        | 'cannot_declare' | 'nothing_to_catch';
    };

export class Match {
  readonly roomCode: string;
  readonly seats: Seat[];
  options: RoomOptions;
  phase: Phase = 'lobby';
  game: GameState | null = null;
  hostSeat = -1;
  /** Epoch ms when the human on turn times out; 0 = no deadline. */
  turnDeadline = 0;
  matchId = '';

  private readonly hooks: MatchHooks;
  private readonly scheduler: Scheduler;
  private readonly rng: Rng;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly timing: Timing;
  private timer: unknown = null;
  private startedAt = 0;
  private moves: LoggedMove[] = [];
  private lastMoveBot = false;
  /** The last move skipped a person: give them a beat before the next bot moves. */
  private pauseNext = false;
  /** Bot catch timers, by exposed seat. */
  private catchTimers = new Map<number, unknown>();

  constructor(config: MatchConfig) {
    this.options = { ...config.options };
    this.roomCode = config.roomCode;
    this.hooks = config.hooks;
    this.scheduler = config.scheduler ?? realScheduler;
    this.rng = config.rng ?? Math.random;
    this.now = config.now ?? Date.now;
    this.newId = config.newId ?? (() => `${this.now().toString(36)}-${Math.floor(this.rng() * 1e9).toString(36)}`);
    this.timing = { ...DEFAULT_TIMING, ...config.timing };
    this.seats = Array.from({ length: this.options.seats }, (_, index) => ({
      index,
      name: botName(index),
      occupant: null,
      connected: false,
      autopilot: false,
      autopilotReason: null,
      timeouts: 0,
      botTurns: 0,
      lastCall: null,
    }));
  }

  // ── lookups ───────────────────────────────────────────────────────

  seatOf(clientId: string): Seat | null {
    return this.seats.find((s) => s.occupant?.clientId === clientId) ?? null;
  }

  isBotControlled(seat: Seat): boolean {
    return seat.occupant === null || seat.autopilot;
  }

  humanSeats(): Seat[] {
    return this.seats.filter((s) => s.occupant !== null);
  }

  hasFreeSeat(): boolean {
    return this.seats.some((s) => s.occupant === null);
  }

  // ── seating ───────────────────────────────────────────────────────

  join(clientId: string, identity: Identity): JoinResult {
    if (identity.kind === 'user' && this.seats.some((s) => s.occupant?.identity.handle === identity.handle)) {
      return { ok: false, reason: 'duplicate_user' }; // one seat per account: no XP farming against yourself
    }
    const seat = this.seats.find((s) => s.occupant === null);
    if (!seat) return { ok: false, reason: 'full' };
    const taken = this.seats.filter((s) => s !== seat).map((s) => s.name);
    seat.occupant = { clientId, identity };
    seat.name = uniqueName(identity.name, taken);
    seat.connected = true;
    seat.autopilot = false;
    seat.autopilotReason = null;
    seat.timeouts = 0;
    seat.botTurns = 0;
    if (this.hostSeat === -1) this.hostSeat = seat.index;
    // A bot seat becoming human changes who must move (timer instead of bot delay).
    if (this.phase === 'playing' && this.game?.current === seat.index) this.schedule();
    this.hooks.onChange();
    return { ok: true, seat: seat.index };
  }

  /** The person left for good (or the reconnection hold ran out): the seat goes back to a bot. */
  leave(clientId: string): void {
    const seat = this.seatOf(clientId);
    if (!seat) return;
    seat.occupant = null;
    seat.name = botName(seat.index);
    seat.connected = false;
    seat.autopilot = false;
    seat.autopilotReason = null;
    seat.timeouts = 0;
    seat.botTurns = 0;
    if (this.hostSeat === seat.index) {
      this.hostSeat = this.humanSeats()[0]?.index ?? -1;
    }
    if (this.phase === 'playing' && this.game?.current === seat.index) this.schedule();
    this.hooks.onChange();
  }

  /** The connection dropped: a bot holds the seat until `reconnect()` or `leave()`. */
  drop(clientId: string): void {
    const seat = this.seatOf(clientId);
    if (!seat) return;
    seat.connected = false;
    seat.autopilot = true;
    seat.autopilotReason = 'disconnect';
    seat.timeouts = 0;
    if (this.phase === 'playing' && this.game?.current === seat.index) this.schedule();
    this.hooks.onChange();
  }

  reconnect(clientId: string): boolean {
    const seat = this.seatOf(clientId);
    if (!seat) return false;
    seat.connected = true;
    if (seat.autopilotReason === 'disconnect') {
      seat.autopilot = false;
      seat.autopilotReason = null;
    }
    if (this.phase === 'playing' && this.game?.current === seat.index) this.schedule();
    this.hooks.onChange();
    return true;
  }

  /** Take the seat back from the bot after timeouts. */
  resume(clientId: string): ActionResult {
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (seat.autopilot && seat.connected) {
      seat.autopilot = false;
      seat.autopilotReason = null;
      seat.timeouts = 0;
      if (this.phase === 'playing' && this.game?.current === seat.index) this.schedule();
      this.hooks.onChange();
    }
    return { ok: true };
  }

  // ── lobby ─────────────────────────────────────────────────────────

  setOptions(clientId: string, patch: OptionsPatch): ActionResult {
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (seat.index !== this.hostSeat) return { ok: false, reason: 'not_host' };
    if (this.phase === 'playing') return { ok: false, reason: 'bad_phase' };
    if (patch.stacking !== undefined) this.options.stacking = patch.stacking;
    if (patch.turnSeconds !== undefined) this.options.turnSeconds = patch.turnSeconds;
    this.hooks.onChange();
    return { ok: true };
  }

  /** Host only. Deals from the lobby, or deals again after a finished game. */
  start(clientId: string): ActionResult {
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (seat.index !== this.hostSeat) return { ok: false, reason: 'not_host' };
    if (this.phase === 'playing') return { ok: false, reason: 'bad_phase' };
    this.deal();
    return { ok: true };
  }

  private deal(): void {
    this.game = createGame({ seats: this.options.seats, stacking: this.options.stacking, rng: this.rng });
    this.phase = 'playing';
    this.matchId = this.newId();
    this.startedAt = this.now();
    this.moves = [];
    this.lastMoveBot = false;
    this.pauseNext = false;
    this.clearCatchTimers();
    for (const seat of this.seats) {
      seat.timeouts = 0;
      seat.botTurns = 0;
      seat.lastCall = null;
      if (seat.occupant !== null) {
        // someone still disconnected from the last game stays on autopilot until they return
        seat.autopilot = !seat.connected;
        seat.autopilotReason = seat.connected ? null : 'disconnect';
      }
    }
    this.schedule();
    this.hooks.onChange();
  }

  // ── moves ─────────────────────────────────────────────────────────

  play(clientId: string, cardId: string, chosenColor?: Color): ActionResult {
    return this.humanMove(clientId, { type: 'play', cardId, ...(chosenColor ? { chosenColor } : {}) });
  }

  draw(clientId: string): ActionResult {
    return this.humanMove(clientId, { type: 'draw' });
  }

  /** LAST CARD: only on your own turn while holding exactly 2 cards, before you play. */
  declareLastCard(clientId: string): ActionResult {
    if (this.phase !== 'playing' || this.game === null) return { ok: false, reason: 'not_playing' };
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (seat.autopilot && !seat.connected) return { ok: false, reason: 'autopilot' };
    if (this.game.current !== seat.index) return { ok: false, reason: 'not_your_turn' };
    if ((this.game.hands[seat.index] as unknown[]).length !== 2) return { ok: false, reason: 'cannot_declare' };
    if (seat.lastCall === 'armed') return { ok: true };
    if (seat.autopilot) {
      seat.autopilot = false;
      seat.autopilotReason = null;
      seat.timeouts = 0;
      this.schedule();
    }
    seat.lastCall = 'armed';
    this.hooks.onEvents([{ type: 'declare', seat: seat.index }], { seat: seat.index, bot: false });
    this.hooks.onChange();
    return { ok: true };
  }

  /** Catch a player who went down to one card without LAST CARD: they take LAST_CARD_PENALTY cards. */
  catchLastCard(clientId: string, target: number): ActionResult {
    if (this.phase !== 'playing' || this.game === null) return { ok: false, reason: 'not_playing' };
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (!this.isExposed(target) || target === seat.index) return { ok: false, reason: 'nothing_to_catch' };
    this.applyCatch(target, seat.index, false);
    return { ok: true };
  }

  private isExposed(target: number): boolean {
    const seat = this.seats[target];
    return (
      this.game !== null && seat !== undefined && seat.lastCall === 'exposed'
      && (this.game.hands[target] as unknown[]).length === 1
    );
  }

  private applyCatch(target: number, by: number, bot: boolean): void {
    const game = this.game as GameState;
    const { state, drawn } = penaltyDraw(game, target, LAST_CARD_PENALTY, this.rng);
    this.game = state;
    (this.seats[target] as Seat).lastCall = null;
    this.clearCatchTimer(target);
    this.moves.push({ t: this.now() - this.startedAt, seat: target, type: 'caught', by, count: drawn, bot });
    this.hooks.onEvents(
      [
        { type: 'caught', seat: target, by, count: drawn },
        { type: 'draw', seat: target, count: drawn, forced: true },
      ],
      { seat: by, bot },
    );
    this.hooks.onChange();
  }

  /** Someone forgot LAST CARD: if any bot sits at the table, it catches them after a short delay. */
  private scheduleBotCatch(target: number): void {
    this.clearCatchTimer(target);
    const catcher = this.seats.find((s) => s.index !== target && this.isBotControlled(s));
    if (!catcher) return;
    const delay = this.timing.catchDelayMs + Math.floor(this.rng() * (this.timing.catchJitterMs + 1));
    this.catchTimers.set(target, this.scheduler.set(() => {
      this.catchTimers.delete(target);
      if (this.phase !== 'playing' || !this.isExposed(target)) return;
      const by = this.seats.find((s) => s.index !== target && this.isBotControlled(s));
      if (by) this.applyCatch(target, by.index, true);
    }, delay));
  }

  private clearCatchTimer(target: number): void {
    const handle = this.catchTimers.get(target);
    if (handle !== undefined) this.scheduler.clear(handle);
    this.catchTimers.delete(target);
  }

  private clearCatchTimers(): void {
    for (const handle of this.catchTimers.values()) this.scheduler.clear(handle);
    this.catchTimers.clear();
  }

  private humanMove(clientId: string, move: Move): ActionResult {
    if (this.phase !== 'playing' || this.game === null) return { ok: false, reason: 'not_playing' };
    const seat = this.seatOf(clientId);
    if (!seat) return { ok: false, reason: 'not_seated' };
    if (seat.autopilot) {
      if (!seat.connected) return { ok: false, reason: 'autopilot' };
      // acting is taking the seat back, with a fresh timeout count
      seat.autopilot = false;
      seat.autopilotReason = null;
      seat.timeouts = 0;
    }
    const result = applyMove(this.game, seat.index, move, this.rng);
    if (!result.ok) {
      this.hooks.onChange(); // seat may have been resumed above
      return { ok: false, reason: result.reason };
    }
    seat.timeouts = 0;
    this.commit(seat.index, result.state, result.events, false);
    return { ok: true };
  }

  private commit(seatIndex: number, state: GameState, events: GameEvent[], bot: boolean): void {
    this.game = state;
    this.lastMoveBot = bot;
    const seat = this.seats[seatIndex] as Seat;
    if (bot && seat.occupant !== null) seat.botTurns++;
    const t = this.now() - this.startedAt;
    for (const e of events) {
      if (e.type === 'play') {
        this.moves.push({
          t, seat: e.seat, type: 'play', card: e.card.id,
          ...(e.chosenColor ? { chosenColor: e.chosenColor } : {}),
          bot,
        });
      } else if (e.type === 'draw') {
        this.moves.push({ t, seat: e.seat, type: 'draw', count: e.count, bot });
      }
    }
    this.hooks.onEvents(events, { seat: seatIndex, bot });
    this.updateLastCall(seat, events);
    this.pauseNext = events.some((e) => e.type === 'skip' && this.seats[e.seat]?.occupant != null);
    if (state.winner !== null) {
      this.finish();
    } else {
      this.schedule();
    }
    this.hooks.onChange();
  }

  /** After `seat` moved: playing down to one card makes it safe (pressed) or exposed (forgot); anything else clears it. */
  private updateLastCall(seat: Seat, events: GameEvent[]): void {
    const game = this.game as GameState;
    const left = (game.hands[seat.index] as unknown[]).length;
    const played = events.some((e) => e.type === 'play' && e.seat === seat.index);
    this.clearCatchTimer(seat.index);
    if (played && left === 1 && game.winner === null) {
      seat.lastCall = seat.lastCall === 'armed' ? 'safe' : 'exposed';
      if (seat.lastCall === 'exposed') this.scheduleBotCatch(seat.index);
    } else {
      seat.lastCall = null;
    }
    // a forced draw (e.g. +2 stacked onto a safe player) also ends a LAST CARD state
    for (const other of this.seats) {
      if (other.lastCall !== null && (game.hands[other.index] as unknown[]).length !== 1 && other.lastCall !== 'armed') {
        other.lastCall = null;
        this.clearCatchTimer(other.index);
      }
    }
  }

  // ── turn scheduling ───────────────────────────────────────────────

  private clearTimer(): void {
    if (this.timer !== null) this.scheduler.clear(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.clearTimer();
    this.turnDeadline = 0;
    if (this.phase !== 'playing' || this.game === null) return;
    const seat = this.seats[this.game.current] as Seat;

    const pause = this.pauseNext ? this.timing.hitPauseMs : 0;
    this.pauseNext = false;

    if (this.isBotControlled(seat)) {
      const delay = pause + this.timing.botDelayMs + Math.floor(this.rng() * (this.timing.botJitterMs + 1));
      this.timer = this.scheduler.set(() => this.botMove(), delay);
    } else if (this.options.turnSeconds > 0) {
      const ms = this.options.turnSeconds * 1000;
      this.turnDeadline = this.now() + ms;
      this.timer = this.scheduler.set(() => this.onTimeout(), ms);
    }
  }

  private botMove(): void {
    this.timer = null;
    if (this.phase !== 'playing' || this.game === null) return;
    const seatIndex = this.game.current;
    this.playFor(seatIndex);
  }

  private onTimeout(): void {
    this.timer = null;
    if (this.phase !== 'playing' || this.game === null) return;
    const seatIndex = this.game.current;
    const seat = this.seats[seatIndex] as Seat;
    seat.timeouts++;
    if (seat.timeouts >= TIMEOUTS_BEFORE_AUTOPILOT) {
      seat.autopilot = true;
      seat.autopilotReason = 'timeout';
    }
    this.playFor(seatIndex);
  }

  /** The bot makes the move for `seatIndex`. Falls back to a draw if the bot ever picked an illegal move. */
  private playFor(seatIndex: number): void {
    const game = this.game as GameState;
    const move = chooseMove(game, seatIndex, this.rng);
    const seat = this.seats[seatIndex] as Seat;
    if (move.type === 'play' && (game.hands[seatIndex] as unknown[]).length === 2 && seat.lastCall !== 'armed') {
      // A bot playing for a person always presses LAST CARD; a plain bot sometimes forgets.
      const forgets = seat.occupant === null && this.rng() < BOT_FORGET_CHANCE;
      if (!forgets) {
        seat.lastCall = 'armed';
        this.hooks.onEvents([{ type: 'declare', seat: seatIndex }], { seat: seatIndex, bot: true });
      }
    }
    let result = applyMove(game, seatIndex, move, this.rng);
    if (!result.ok) result = applyMove(game, seatIndex, { type: 'draw' }, this.rng);
    if (result.ok) this.commit(seatIndex, result.state, result.events, true);
  }

  // ── results ───────────────────────────────────────────────────────

  private finish(): void {
    this.clearTimer();
    this.clearCatchTimers();
    this.turnDeadline = 0;
    this.phase = 'finished';
    const doc = this.buildDoc('finished');
    this.hooks.onFinished(
      {
        game: doc.game,
        matchId: doc.matchId,
        roomCode: doc.roomCode,
        startedAt: doc.startedAt,
        endedAt: doc.endedAt,
        durationMs: doc.durationMs,
        options: doc.options,
        humanPlayers: doc.humanPlayers,
        players: doc.players,
      },
      doc,
    );
  }

  /** Stop timers; if a game was running, return its log marked "abandoned" (nothing is reported to the dashboard). */
  dispose(): MatchDoc | null {
    this.clearTimer();
    this.clearCatchTimers();
    this.turnDeadline = 0;
    if (this.phase !== 'playing' || this.game === null) return null;
    this.phase = 'finished';
    return this.buildDoc('abandoned');
  }

  private buildDoc(status: 'finished' | 'abandoned'): MatchDoc {
    const game = this.game as GameState;
    const table = status === 'finished' ? standings(game) : [];
    const endedAt = this.now();
    const players: PlayerResult[] = this.seats.map((seat) => {
      const row = table.find((r) => r.seat === seat.index);
      const hand = game.hands[seat.index] ?? [];
      const winner = row?.winner ?? false;
      const identity = seat.occupant?.identity ?? null;
      return {
        seat: seat.index,
        kind: identity ? identity.kind : 'bot',
        handle: identity ? identity.handle : null,
        name: seat.name,
        role: identity ? identity.role : null,
        rank: row?.rank ?? null,
        winner,
        cardsLeft: hand.length,
        handPoints: row?.handPoints ?? handPoints(hand),
        score: row?.score ?? 0,
        afk: identity !== null && (seat.autopilot || (winner && this.lastMoveBot)),
        timeouts: identity ? seat.timeouts : 0,
        botTurns: identity ? seat.botTurns : 0,
      };
    });
    return {
      game: 'wildcard',
      matchId: this.matchId,
      roomCode: this.roomCode,
      startedAt: new Date(this.startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationMs: endedAt - this.startedAt,
      options: { ...this.options },
      humanPlayers: this.humanSeats().length,
      status,
      players,
      moves: this.moves.slice(0, 2000),
    };
  }
}

export function botName(index: number): string {
  return `Bot ${index + 1}`;
}
