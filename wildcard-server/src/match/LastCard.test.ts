import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TIMING } from './Match.ts';
import { harness, type Harness } from './testkit.ts';
import { LAST_CARD_PENALTY, type Card, type Color, type ColorValue, type GameState } from '../rules/uno.ts';
import type { Identity } from '../types.ts';

const guest = (name: string): Identity => ({ kind: 'guest', handle: null, name, role: null });
const card = (color: Color, value: ColorValue, copy = 0): Card => ({ id: `${color}_${value}_${copy}`, kind: 'color', color, value });

const MAX_CATCH_WAIT = DEFAULT_TIMING.catchDelayMs + DEFAULT_TIMING.catchJitterMs + 1;

/** Seat 0 on turn with [red 5, red 7] on a red 1; everyone else holds 5 blue cards (no winner possible soon). */
function table(h: Harness, people: Identity[]): void {
  people.forEach((id, i) => assert.equal(h.match.join(`c${i}`, id).ok, true));
  assert.deepEqual(h.match.start('c0'), { ok: true });
  const g = h.match.game!;
  const used = new Set(['red_5_0', 'red_7_0', 'red_1_0']);
  const others = (seat: number): Card[] => (['2', '3', '4', '6', '8'] as ColorValue[]).map((v) => card('blue', v, seat % 2));
  const hands = g.hands.map((_, seat) => (seat === 0 ? [card('red', '5'), card('red', '7')] : others(seat)));
  hands.flat().forEach((c) => used.add(c.id));
  const next: GameState = {
    ...g,
    hands,
    discard: [card('red', '1')],
    drawPile: g.drawPile.concat(g.discard, g.hands.flat()).filter((c, i, all) => !used.has(c.id) && all.findIndex((x) => x.id === c.id) === i),
    activeColor: 'red',
    current: 0,
    direction: 1,
    pending: 0,
    pendingKind: null,
    winner: null,
  };
  h.match.game = next;
  h.match.reconnect('c0'); // re-arm the turn timer for the new situation
}

const eventTypes = (h: Harness) => h.events.flatMap((e) => e.events.map((x) => x.type));

test('LAST CARD pressed before playing: the player is safe and cannot be caught', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  assert.deepEqual(h.match.declareLastCard('c0'), { ok: true });
  assert.equal(h.match.seats[0]!.lastCall, 'armed');
  assert.ok(eventTypes(h).includes('declare'));
  assert.deepEqual(h.match.play('c0', 'red_5_0'), { ok: true });
  assert.equal(h.match.game!.hands[0]!.length, 1);
  assert.equal(h.match.seats[0]!.lastCall, 'safe');
  assert.deepEqual(h.match.catchLastCard('c1', 0), { ok: false, reason: 'nothing_to_catch' });
  assert.equal(h.match.game!.hands[0]!.length, 1);
});

test('forgetting LAST CARD: anyone else can catch you once, you take 4 cards', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  assert.deepEqual(h.match.play('c0', 'red_5_0'), { ok: true });
  assert.equal(h.match.seats[0]!.lastCall, 'exposed');
  assert.deepEqual(h.match.catchLastCard('c0', 0), { ok: false, reason: 'nothing_to_catch' }); // not yourself
  assert.deepEqual(h.match.catchLastCard('c1', 1), { ok: false, reason: 'nothing_to_catch' }); // not exposed
  const turnBefore = h.match.game!.current;
  assert.deepEqual(h.match.catchLastCard('c1', 0), { ok: true });
  assert.equal(h.match.game!.hands[0]!.length, 1 + LAST_CARD_PENALTY);
  assert.equal(h.match.seats[0]!.lastCall, null);
  assert.equal(h.match.game!.current, turnBefore, 'a catch does not change whose turn it is');
  const caught = h.events.flatMap((e) => e.events).find((e) => e.type === 'caught');
  assert.deepEqual(caught, { type: 'caught', seat: 0, by: 1, count: LAST_CARD_PENALTY });
  assert.deepEqual(h.match.catchLastCard('c1', 0), { ok: false, reason: 'nothing_to_catch' }); // only once
});

test('LAST CARD only on your own turn with exactly 2 cards', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  assert.deepEqual(h.match.declareLastCard('c1'), { ok: false, reason: 'not_your_turn' });
  h.match.game = { ...h.match.game!, hands: [[card('red', '5'), card('red', '7'), card('red', '9')], h.match.game!.hands[1]!] };
  assert.deepEqual(h.match.declareLastCard('c0'), { ok: false, reason: 'cannot_declare' });
  assert.deepEqual(h.match.declareLastCard('nobody'), { ok: false, reason: 'not_seated' });
});

test('the catch window closes when the player who forgot makes their next move', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  h.match.play('c0', 'red_5_0'); // forgot
  assert.equal(h.match.seats[0]!.lastCall, 'exposed');
  assert.deepEqual(h.match.draw('c1'), { ok: true }); // Ben does not catch, just plays on
  assert.equal(h.match.seats[0]!.lastCall, 'exposed', 'still catchable until Ann moves');
  assert.deepEqual(h.match.draw('c0'), { ok: true });
  assert.equal(h.match.seats[0]!.lastCall, null);
  assert.deepEqual(h.match.catchLastCard('c1', 0), { ok: false, reason: 'nothing_to_catch' });
});

test('drawing after pressing LAST CARD clears it (no stale "armed")', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  h.match.declareLastCard('c0');
  h.match.draw('c0');
  assert.equal(h.match.seats[0]!.lastCall, null);
});

test('a bot at the table catches a forgetful person after a few seconds', () => {
  const h = harness({ seats: 2, turnSeconds: 0 });
  table(h, [guest('Ann')]);
  h.match.play('c0', 'red_5_0'); // forgot; seat 1 is a bot
  assert.equal(h.match.seats[0]!.lastCall, 'exposed');
  h.clock.advance(DEFAULT_TIMING.catchDelayMs - 1);
  assert.equal(h.match.seats[0]!.lastCall, 'exposed', 'people get the first chance to catch');
  h.clock.advance(MAX_CATCH_WAIT);
  assert.ok(h.match.game!.hands[0]!.length >= 1 + LAST_CARD_PENALTY);
  const caught = h.events.find((e) => e.events.some((x) => x.type === 'caught'));
  assert.ok(caught && caught.bot);
});

test('a person catching first beats the bot; the bot timer does nothing after', () => {
  const h = harness({ seats: 3, turnSeconds: 0 });
  table(h, [guest('Ann'), guest('Ben')]);
  h.match.play('c0', 'red_5_0');
  assert.deepEqual(h.match.catchLastCard('c1', 0), { ok: true });
  const after = h.match.game!.hands[0]!.length;
  h.clock.advance(MAX_CATCH_WAIT);
  assert.equal(h.events.flatMap((e) => e.events).filter((e) => e.type === 'caught').length, 1);
  assert.ok(h.match.game!.hands[0]!.length >= after);
});

test('bots press LAST CARD themselves (and the game still finishes)', () => {
  const h = harness({ seats: 4 });
  h.match.join('c0', guest('Ann'));
  h.match.start('c0');
  h.match.leave('c0'); // an all-bot table
  for (let i = 0; i < 2000 && h.match.phase === 'playing'; i++) h.clock.advance(5000);
  assert.equal(h.match.phase, 'finished');
  assert.ok(eventTypes(h).includes('declare'));
});
