import { describe, expect, it } from 'vitest';
import type { PlayerId, Snapshot, ServerErrorCode, StrokeId } from '../src/lib/protocol';
import { GameEngine, type Effect, type EngineOptions } from './engine';
import { SqliteMatchStore } from './db';

const TEST_PROMPTS = {
	animal: ['cat', 'dog', 'rabbit'],
	food: ['pizza', 'taco', 'apple'],
	vehicle: ['car', 'bus', 'boat']
};

function createEngine(overrides: Partial<EngineOptions> = {}): {
	engine: GameEngine;
	store: SqliteMatchStore;
} {
	const store = overrides.repository instanceof SqliteMatchStore
		? overrides.repository
		: new SqliteMatchStore(':memory:');
	let idCounter = 0;
	let tokenCounter = 0;
	let roomCounter = 0;
	const engine = new GameEngine({
		readyMs: 100,
		drawMs: 1000,
		reconnectGraceMs: 500,
		rng: () => 0,
		prompts: TEST_PROMPTS,
		newId: () => `id-${++idCounter}`,
		newToken: () => `tok-${++tokenCounter}`,
		newRoomId: () => `room-${String(++roomCounter).padStart(8, '0')}`,
		repository: store,
		...overrides
	});
	return { engine, store };
}

function lastSnapshot(effects: Effect[], target: PlayerId): Snapshot | null {
	for (let index = effects.length - 1; index >= 0; index -= 1) {
		const effect = effects[index];
		if (effect && effect.target === target && effect.message.type === 'snapshot') {
			return effect.message.snapshot;
		}
	}
	return null;
}

function errorCodesFor(effects: Effect[], target: PlayerId): ServerErrorCode[] {
	return effects
		.filter((effect) => effect.target === target && effect.message.type === 'error')
		.map((effect) => (effect.message.type === 'error' ? effect.message.code : 'bad_message'));
}

function pair(engine: GameEngine, now = 0) {
	const a = engine.connect(undefined, now);
	const b = engine.connect(undefined, now + 10);
	engine.handle(a.playerId, { type: 'queue_join' }, now + 20);
	const effects = engine.handle(b.playerId, { type: 'queue_join' }, now + 30);
	const snapshotA = lastSnapshot(effects, a.playerId);
	const snapshotB = lastSnapshot(effects, b.playerId);
	if (!snapshotA?.match || !snapshotB?.match) throw new Error('pair failed');
	const aDrawer = snapshotA.match.self.roundRole === 'A';
	const drawer = aDrawer ? a : b;
	const guesser = aDrawer ? b : a;
	const drawerSnapshot = aDrawer ? snapshotA : snapshotB;
	const guesserSnapshot = aDrawer ? snapshotB : snapshotA;
	return { a, b, drawer, guesser, snapshotA, snapshotB, drawerSnapshot, guesserSnapshot, matchId: snapshotA.match.id };
}

describe('Pictionary game flow', () => {
	it('runs two rounds with live guesses, reveal chat, role swap, timeout, and rematch', () => {
		const { engine, store } = createEngine();
		const game = pair(engine);
		const match = game.drawerSnapshot.match!;
		expect(match.phase).toBe('matched');
		expect(match.category).not.toBeNull();
		expect(game.drawerSnapshot.match!.self.prompt).toBeTruthy();
		expect(game.guesserSnapshot.match!.self.prompt).toBeNull();
		expect(game.drawerSnapshot.match!.self.roundRole).toBe('A');
		expect(game.guesserSnapshot.match!.self.roundRole).toBe('B');

		const ready = engine.tick(130);
		const readyDrawer = lastSnapshot(ready, game.drawer.playerId)!;
		expect(readyDrawer.match!.phase).toBe('round1_draw');
		expect(readyDrawer.match!.self.canDraw).toBe(true);
		expect(lastSnapshot(ready, game.guesser.playerId)!.match!.self.canDraw).toBe(false);

		const prompt = readyDrawer.match!.self.prompt!;
		const strokeId = 's1' as StrokeId;
		engine.handle(game.drawer.playerId, { type: 'stroke_start', strokeId, x: 0.1, y: 0.2 }, 140);
		engine.handle(
			game.drawer.playerId,
			{ type: 'stroke_points', strokeId, points: [{ x: 0.2, y: 0.3 }] },
			150
		);
		const strokeEnd = engine.handle(game.drawer.playerId, { type: 'stroke_end', strokeId }, 160);
		expect(strokeEnd.some((effect) => effect.message.type === 'stroke')).toBe(true);

		const firstGuess = engine.handle(
			game.guesser.playerId,
			{ type: 'guess_submit', guess: 'wrong' },
			200
		);
		const guesserView = lastSnapshot(firstGuess, game.guesser.playerId)!;
		expect(guesserView.match!.guesses).toEqual([{ text: 'wrong', correct: false }]);
		const fast = engine.handle(
			game.guesser.playerId,
			{ type: 'guess_submit', guess: prompt },
			300
		);
		expect(errorCodesFor(fast, game.guesser.playerId)).toEqual(['rate_limited']);

		const correct = engine.handle(
			game.guesser.playerId,
			{ type: 'guess_submit', guess: `  ${prompt.toUpperCase()}!  ` },
			750
		);
		const reveal = lastSnapshot(correct, game.drawer.playerId)!.match!;
		expect(reveal.phase).toBe('round1_reveal');
		expect(reveal.roundResult).toMatchObject({
			round: 1,
			prompt,
			guessed: true,
			attempts: 2
		});
		expect(reveal.guesses).toEqual([
			{ text: 'wrong', correct: false },
			{ text: `${prompt.toUpperCase()}!`, correct: true }
		]);
		expect(reveal.completedRounds).toHaveLength(1);

		const chat = engine.handle(game.drawer.playerId, { type: 'chat_send', text: '  nice  ' }, 800);
		const chatView = lastSnapshot(chat, game.drawer.playerId)!.match!;
		expect(chatView.chat).toEqual([{ alias: reveal.self.alias, text: 'nice', self: true }]);
		const chatFast = engine.handle(game.guesser.playerId, { type: 'chat_send', text: 'hey' }, 900);
		expect(errorCodesFor(chatFast, game.guesser.playerId)).toEqual([]);
		const chatRate = engine.handle(game.guesser.playerId, { type: 'chat_send', text: 'again' }, 1200);
		expect(errorCodesFor(chatRate, game.guesser.playerId)).toEqual(['rate_limited']);

		const nextA = engine.handle(game.drawer.playerId, { type: 'next_ready' }, 2000);
		expect(lastSnapshot(nextA, game.drawer.playerId)!.match!.self.ready).toBe(true);
		expect(lastSnapshot(nextA, game.drawer.playerId)!.match!.opponent.ready).toBe(false);
		const nextB = engine.handle(game.guesser.playerId, { type: 'next_ready' }, 2100);
		const round2A = lastSnapshot(nextB, game.a.playerId)!.match!;
		expect(round2A.phase).toBe('round2_draw');
		expect(round2A.round).toBe(2);
		const drawerRound2Role = lastSnapshot(nextB, game.drawer.playerId)!.match!.self.roundRole;
		expect(drawerRound2Role).toBe(reveal.self.roundRole === 'A' ? 'B' : 'A');
		expect(round2A.chat).toEqual([]);
		const round2B = lastSnapshot(nextB, game.b.playerId)!.match!;
		const round2Category = round2A.category!;
		const round2Prompt = [round2A.self.prompt, round2B.self.prompt].find((value) => value !== null)!;
		expect(round2Category).not.toBe(reveal.category);
		expect(round2Prompt).not.toBe(prompt);

		const timeout = engine.tick(3100);
		const complete = lastSnapshot(timeout, game.a.playerId)!.match!;
		expect(complete.phase).toBe('complete');
		expect(complete.roundResult).toMatchObject({
			round: 2,
			prompt: round2Prompt,
			guessed: false,
			attempts: 0,
			timeMs: 1000
		});
		expect(complete.completedRounds).toHaveLength(2);

		const completeChat = engine.handle(game.a.playerId, { type: 'chat_send', text: 'gg' }, 3200);
		expect(lastSnapshot(completeChat, game.b.playerId)!.match!.chat).toHaveLength(1);

		const rematchA = engine.handle(game.a.playerId, { type: 'rematch_ready' }, 3300);
		expect(lastSnapshot(rematchA, game.b.playerId)!.match!.opponent.ready).toBe(true);
		const rematchB = engine.handle(game.b.playerId, { type: 'rematch_ready' }, 3400);
		const restartedA = lastSnapshot(rematchB, game.a.playerId)!.match!;
		const restartedB = lastSnapshot(rematchB, game.b.playerId)!.match!;
		expect(restartedA.id).not.toBe(game.matchId);
		expect(restartedA.phase).toBe('matched');
		expect(restartedA.completedRounds).toEqual([]);
		const restartedPrompts = [restartedA.self.prompt, restartedB.self.prompt].filter(
			(value): value is string => value !== null
		);
		expect(restartedPrompts).toHaveLength(1);
		expect(restartedPrompts).not.toContain(prompt);
		expect(restartedPrompts).not.toContain(round2Prompt);
		expect(store.metrics()).toMatchObject({ completedMatches: 1, rematches: 1 });
	});

	it('abandons when a reveal player disconnects past grace and lets the other requeue immediately', () => {
		const { engine } = createEngine();
		const game = pair(engine);
		engine.tick(1130);
		engine.disconnect(game.guesser.playerId, 1200);
		const notice = engine.tick(1200);
		expect(notice).toEqual([]);
		const abandon = engine.tick(1700);
		expect(lastSnapshot(abandon, game.drawer.playerId)!.match!.phase).toBe('abandoned');

		const second = createEngine();
		const game2 = pair(second.engine);
		second.engine.tick(1130);
		second.engine.disconnect(game2.guesser.playerId, 1200);
		const left = second.engine.handle(game2.drawer.playerId, { type: 'queue_join' }, 1250);
		const self = lastSnapshot(left, game2.drawer.playerId)!;
		expect(self.match).toBeNull();
		expect(self.self.queued).toBe(true);
	});

	it('lets one player find a new player from complete and disables the other rematch', () => {
		const { engine } = createEngine();
		const game = pair(engine);
		engine.tick(130);
		const prompt = game.drawerSnapshot.match!.self.prompt!;
		engine.handle(game.guesser.playerId, { type: 'guess_submit', guess: prompt }, 300);
		engine.handle(game.drawer.playerId, { type: 'next_ready' }, 400);
		engine.handle(game.guesser.playerId, { type: 'next_ready' }, 500);
		engine.tick(1500);
		const complete = engine.handle(game.drawer.playerId, { type: 'queue_join' }, 1600);
		const opponentView = lastSnapshot(complete, game.guesser.playerId)!.match!;
		expect(opponentView.phase).toBe('complete');
		expect(opponentView.opponent.online).toBe(false);
		const rematch = engine.handle(game.guesser.playerId, { type: 'rematch_ready' }, 1700);
		expect(errorCodesFor(rematch, game.guesser.playerId)).toEqual(['not_ready']);
	});

	it('creates a single-use private room link and rejects reuse', () => {
		const { engine } = createEngine();
		const inviter = engine.connect(undefined, 0);
		const created = engine.handle(inviter.playerId, { type: 'room_create' }, 10);
		const roomId = lastSnapshot(created, inviter.playerId)!.self.inviteRoomId;
		expect(roomId).toBeTruthy();

		const guest = engine.connect(undefined, 20);
		const joined = engine.handle(guest.playerId, { type: 'room_join', roomId: roomId! }, 30);
		const guestSnap = lastSnapshot(joined, guest.playerId)!;
		const inviterSnap = lastSnapshot(joined, inviter.playerId)!;
		expect(guestSnap.match?.phase).toBe('matched');
		expect(inviterSnap.match?.id).toBe(guestSnap.match?.id);
		expect(inviterSnap.self.inviteRoomId).toBeNull();

		const late = engine.connect(undefined, 40);
		const reuse = engine.handle(late.playerId, { type: 'room_join', roomId: roomId! }, 50);
		expect(errorCodesFor(reuse, late.playerId)).toEqual(['room_unavailable']);
	});

	it('cancels a room when the inviter leaves', () => {
		const { engine } = createEngine();
		const inviter = engine.connect(undefined, 0);
		const created = engine.handle(inviter.playerId, { type: 'room_create' }, 10);
		const roomId = lastSnapshot(created, inviter.playerId)!.self.inviteRoomId!;
		const canceled = engine.handle(inviter.playerId, { type: 'room_leave' }, 20);
		expect(lastSnapshot(canceled, inviter.playerId)!.self.inviteRoomId).toBeNull();
		const guest = engine.connect(undefined, 30);
		const joined = engine.handle(guest.playerId, { type: 'room_join', roomId }, 40);
		expect(errorCodesFor(joined, guest.playerId)).toEqual(['room_unavailable']);
	});

	it('caps shared guess feed to the latest 8 during draw and shows all at reveal', () => {
		const { engine } = createEngine({ drawMs: 10_000, rng: () => 0.1 });
		const game = pair(engine);
		engine.tick(130);
		for (let index = 0; index < 9; index += 1) {
			engine.handle(
				game.guesser.playerId,
				{ type: 'guess_submit', guess: `wrong-${index}` },
				200 + index * 600
			);
		}
		const live = engine.connect(undefined, 6000);
		expect(live.playerId).toBeTruthy();
		const snapshot = lastSnapshot(
			engine.handle(game.guesser.playerId, { type: 'guess_submit', guess: 'wrong-last' }, 8000),
			game.drawer.playerId
		)!;
		expect(snapshot.match!.guesses).toHaveLength(8);
		expect(snapshot.match!.guesses[0]!.text).toBe('wrong-2');
	});
});
