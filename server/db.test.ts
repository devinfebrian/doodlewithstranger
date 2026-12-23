import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlayerId, ServerErrorCode, Snapshot, StrokeId } from '../src/lib/protocol';
import { GameEngine, type Effect, type EngineOptions } from './engine';
import { SqliteMatchStore } from './db';

const TEST_PROMPTS = {
	animal: ['cat', 'dog', 'rabbit'],
	food: ['pizza', 'taco', 'apple'],
	vehicle: ['car', 'bus', 'boat']
};

const tempDirs: string[] = [];

function tempDb(): string {
	const dir = mkdtempSync(join(tmpdir(), 'doodle-db-'));
	tempDirs.push(dir);
	return join(dir, 'doodle.db');
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function createEngine(repository: SqliteMatchStore, overrides: Partial<EngineOptions> = {}) {
	let idCounter = 0;
	let tokenCounter = 0;
	const engine = new GameEngine({
		readyMs: 100,
		drawMs: 1000,
		reconnectGraceMs: 500,
		rng: () => 0,
		prompts: TEST_PROMPTS,
		newId: () => `id-${++idCounter}`,
		newToken: () => `tok-${++tokenCounter}`,
		newRoomId: () => `room-${String(++tokenCounter).padStart(8, '0')}`,
		repository,
		...overrides
	});
	return engine;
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

function pair(engine: GameEngine) {
	const a = engine.connect(undefined, 0);
	const b = engine.connect(undefined, 10);
	engine.handle(a.playerId, { type: 'queue_join' }, 20);
	const effects = engine.handle(b.playerId, { type: 'queue_join' }, 30);
	const aDrawer = lastSnapshot(effects, a.playerId)!.match!.self.roundRole === 'A';
	const drawer = aDrawer ? a : b;
	const guesser = aDrawer ? b : a;
	const drawerPrompt = lastSnapshot(effects, drawer.playerId)!.match!.self.prompt!;
	return { a, b, drawer, guesser, drawerPrompt };
}

describe('SqliteMatchStore schema reset', () => {
	it('drops old tables and recreates the new schema on startup', () => {
		const path = tempDb();
		const old = new Database(path, { create: true });
		old.run('CREATE TABLE matches (id TEXT PRIMARY KEY, round1_scribble_revealed INTEGER)');
		old.run('CREATE TABLE clips (id TEXT PRIMARY KEY)');
		old.run("INSERT INTO matches (id, round1_scribble_revealed) VALUES ('old', 1)");
		old.close();

		const store = new SqliteMatchStore(path);
		store.close();

		const check = new Database(path, { readonly: true });
		const columns = check.query('PRAGMA table_info(matches)').all() as Array<{ name: string }>;
		expect(columns.map((column) => column.name)).toContain('round1_prompt');
		expect(columns.map((column) => column.name)).not.toContain('round1_scribble_revealed');
		const clipTable = check.query("SELECT name FROM sqlite_master WHERE name = 'clips'").get();
		expect(clipTable).toBeNull();
		const rows = check.query('SELECT COUNT(*) AS count FROM matches').get() as { count: number };
		expect(rows.count).toBe(0);
		check.close();
	});
});

describe('engine persistence recovery', () => {
	it('restores an active draw match with strokes after restart', () => {
		const path = tempDb();
		const store1 = new SqliteMatchStore(path);
		const engine1 = createEngine(store1);
		const game = pair(engine1);
		engine1.tick(130);
		const strokeId = 's1' as StrokeId;
		engine1.handle(game.drawer.playerId, { type: 'stroke_start', strokeId, x: 0.2, y: 0.3 }, 140);
		engine1.handle(
			game.drawer.playerId,
			{ type: 'stroke_points', strokeId, points: [{ x: 0.4, y: 0.5 }] },
			150
		);
		const drawerToken = game.drawer.token;
		store1.close();

		const store2 = new SqliteMatchStore(path);
		const engine2 = createEngine(store2);
		engine2.recover(200);
		const restored = engine2.connect(drawerToken, 210);
		expect(restored.snapshot.match?.phase).toBe('round1_draw');
		expect(restored.snapshot.match?.strokes).toHaveLength(1);
		expect(restored.snapshot.match?.strokes[0]?.id).toBe('s1');
		expect(restored.snapshot.match?.strokes[0]?.points).toHaveLength(2);
		store2.close();
	});

	it('abandons an active reveal match on restart', () => {
		const path = tempDb();
		const store1 = new SqliteMatchStore(path);
		const engine1 = createEngine(store1);
		const game = pair(engine1);
		engine1.tick(1130);
		const token = game.drawer.token;
		store1.close();

		const store2 = new SqliteMatchStore(path);
		const engine2 = createEngine(store2);
		engine2.recover(1200);
		const restored = engine2.connect(token, 1210);
		expect(restored.snapshot.match?.phase).toBe('abandoned');
		expect(restored.snapshot.match?.abandonedReason).toBe('persistence');
		const loaded = store2.loadMatch(restored.snapshot.match!.id);
		expect(loaded.kind).toBe('ok');
		if (loaded.kind === 'ok') {
			expect(loaded.state.match.status).toBe('abandoned');
		}
		store2.close();
	});

	it('restores a complete match without ephemeral guesses or chat', () => {
		const path = tempDb();
		const store1 = new SqliteMatchStore(path);
		const engine1 = createEngine(store1);
		const game = pair(engine1);
		engine1.tick(130);
		engine1.handle(game.guesser.playerId, { type: 'guess_submit', guess: game.drawerPrompt }, 300);
		engine1.handle(game.drawer.playerId, { type: 'next_ready' }, 400);
		engine1.handle(game.guesser.playerId, { type: 'next_ready' }, 500);
		engine1.tick(1500);
		engine1.handle(game.drawer.playerId, { type: 'chat_send', text: 'good game' }, 1600);
		const token = game.drawer.token;
		store1.close();

		const store2 = new SqliteMatchStore(path);
		const engine2 = createEngine(store2);
		engine2.recover(1700);
		const restored = engine2.connect(token, 1710);
		expect(restored.snapshot.match?.phase).toBe('complete');
		expect(restored.snapshot.match?.completedRounds).toHaveLength(2);
		expect(restored.snapshot.match?.chat).toEqual([]);
		expect(restored.snapshot.match?.completedRounds[0]).toMatchObject({
			round: 1,
			prompt: game.drawerPrompt,
			guessed: true,
			attempts: 1
		});
		expect(store2.metrics().completedMatches).toBe(1);
		store2.close();
	});
});
