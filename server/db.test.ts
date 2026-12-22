import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIP_VERSION, parseClipPayload, type ClipPayload } from '../src/lib/clip';
import {
	parseServerMessage,
	type ClipId,
	type PlayerId,
	type ReconnectToken,
	type Snapshot
} from '../src/lib/protocol';
import { GameEngine, type Effect, type EngineOptions } from './engine';
import { openGameRepository, readClip } from './db';
import type { GameRepository, PersistedMatchState } from './repository';

const T0 = 1_000_000;

function createTempDatabase() {
	const dir = mkdtempSync(join(tmpdir(), 'doodle-db-'));
	const path = join(dir, 'doodle-test.db');
	let repository = openGameRepository(path);
	return {
		path,
		get repository() {
			return repository;
		},
		reopen() {
			try {
				repository.close();
			} catch {
				// Already closed by a test.
			}
			repository = openGameRepository(path);
			return repository;
		},
		dispose() {
			try {
				repository.close();
			} catch {
				// Already closed by a test.
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	};
}

function withReadonlyDatabase<T>(path: string, operation: (db: Database) => T): T {
	const db = new Database(path, { readonly: true });
	try {
		return operation(db);
	} finally {
		db.close();
	}
}

function createGame(repository: GameRepository, options: Partial<EngineOptions> = {}) {
	let idCounter = 0;
	let tokenCounter = 0;
	let clipCounter = 0;
	const engine = new GameEngine({
		readyMs: 100,
		scribbleMs: 200,
		drawMs: 300,
		revealMs: 400,
		reconnectGraceMs: 500,
		categories: ['animal', 'food'],
		rng: () => 0,
		newId: () => `id_${++idCounter}`,
		newToken: () => `tok_${++tokenCounter}`,
		newClipId: () => `clip_${++clipCounter}`,
		repository,
		...options
	});
	const a = engine.connect(undefined, T0);
	const b = engine.connect(undefined, T0);
	engine.handle(a.playerId, { type: 'queue_join' }, T0);
	engine.handle(b.playerId, { type: 'queue_join' }, T0);
	const snapA = engine.connect(a.token, T0).snapshot;
	const snapB = engine.connect(b.token, T0).snapshot;
	const roleAId = snapA.match!.self.roundRole === 'A' ? a.playerId : b.playerId;
	const roleBId = roleAId === a.playerId ? b.playerId : a.playerId;
	const aliasA = roleAId === a.playerId ? snapA.match!.self.alias : snapB.match!.self.alias;
	const aliasB = roleBId === a.playerId ? snapA.match!.self.alias : snapB.match!.self.alias;
	const tokens = new Map<PlayerId, ReconnectToken>([
		[a.playerId, a.token],
		[b.playerId, b.token]
	]);
	return {
		engine,
		a,
		b,
		tokens,
		roleAId,
		roleBId,
		aliasA,
		aliasB,
		matchId: snapA.match!.id,
		snapA,
		snapB
	};
}

function createRestartedEngine(
	repository: GameRepository,
	options: Partial<EngineOptions> = {}
): GameEngine {
	let idCounter = 0;
	let tokenCounter = 0;
	let clipCounter = 0;
	return new GameEngine({
		readyMs: 100,
		scribbleMs: 200,
		drawMs: 300,
		revealMs: 400,
		reconnectGraceMs: 500,
		categories: ['animal', 'food'],
		rng: () => 0,
		newId: () => `restart_id_${++idCounter}`,
		newToken: () => `restart_tok_${++tokenCounter}`,
		newClipId: () => `restart_clip_${++clipCounter}`,
		repository,
		...options
	});
}

function lastSnapshotFor(effects: Effect[], playerId: PlayerId): Snapshot {
	for (let index = effects.length - 1; index >= 0; index--) {
		const effect = effects[index]!;
		if (effect.target === playerId && effect.message.type === 'snapshot') {
			return effect.message.snapshot;
		}
	}
	throw new Error(`No snapshot effect for ${playerId}`);
}

function sampleClipPayload(): ClipPayload {
	return {
		version: CLIP_VERSION,
		rounds: [
			{
				round: 1,
				scribblerAlias: 'Otter',
				finisherAlias: 'Panda',
				durations: { scribbleMs: 200, drawMs: 300 },
				strokes: [
					{
						id: 's1' as never,
						round: 1,
						kind: 'scribble',
						points: [{ x: 0.25, y: 0.5, t: 100 }]
					}
				],
				result: {
					round: 1,
					category: 'animal',
					label: 'Cat',
					guess: 'cat',
					outcome: 'correct'
				}
			},
			{
				round: 2,
				scribblerAlias: 'Panda',
				finisherAlias: 'Otter',
				durations: { scribbleMs: 200, drawMs: 300 },
				strokes: [],
				result: {
					round: 2,
					category: 'food',
					label: null,
					guess: 'pizza',
					outcome: 'no_label'
				}
			}
		]
	};
}

function errorCodesFor(effects: Effect[], playerId: PlayerId): string[] {
	const codes: string[] = [];
	for (const effect of effects) {
		if (effect.target === playerId && effect.message.type === 'error') codes.push(effect.message.code);
	}
	return codes;
}

function expectValidEffects(effects: Effect[]): void {
	for (const effect of effects) {
		expect(parseServerMessage(JSON.stringify(effect.message)).ok).toBe(true);
	}
}

class FlakyRepository implements GameRepository {
	failOn: keyof GameRepository | null = null;

	constructor(private readonly inner: GameRepository) {}

	private guard(name: keyof GameRepository): void {
		if (this.failOn === name) {
			this.failOn = null;
			throw new Error('injected repository failure');
		}
	}

	createMatch(...args: Parameters<GameRepository['createMatch']>): void {
		this.guard('createMatch');
		this.inner.createMatch(...args);
	}

	saveMatch(...args: Parameters<GameRepository['saveMatch']>): void {
		this.guard('saveMatch');
		this.inner.saveMatch(...args);
	}

	createStroke(...args: Parameters<GameRepository['createStroke']>): void {
		this.guard('createStroke');
		this.inner.createStroke(...args);
	}

	appendStrokePoints(...args: Parameters<GameRepository['appendStrokePoints']>): void {
		this.guard('appendStrokePoints');
		this.inner.appendStrokePoints(...args);
	}

	endStroke(...args: Parameters<GameRepository['endStroke']>): void {
		this.guard('endStroke');
		this.inner.endStroke(...args);
	}

	saveLabel(...args: Parameters<GameRepository['saveLabel']>): void {
		this.guard('saveLabel');
		this.inner.saveLabel(...args);
	}

	saveBet(...args: Parameters<GameRepository['saveBet']>): void {
		this.guard('saveBet');
		this.inner.saveBet(...args);
	}

	listActiveMatchIds(): PersistedMatchState['match']['id'][] {
		this.guard('listActiveMatchIds');
		return this.inner.listActiveMatchIds();
	}

	findLatestMatchIdByTokenHash(tokenHash: string): PersistedMatchState['match']['id'] | null {
		this.guard('findLatestMatchIdByTokenHash');
		return this.inner.findLatestMatchIdByTokenHash(tokenHash);
	}

	loadMatchState(matchId: PersistedMatchState['match']['id']): PersistedMatchState {
		this.guard('loadMatchState');
		return this.inner.loadMatchState(matchId);
	}

	loadMatchIdentity(matchId: PersistedMatchState['match']['id']) {
		this.guard('loadMatchIdentity');
		return this.inner.loadMatchIdentity(matchId);
	}

	abandonMatchById(
		matchId: PersistedMatchState['match']['id'],
		at: number,
		reason: Parameters<GameRepository['abandonMatchById']>[2]
	): void {
		this.guard('abandonMatchById');
		this.inner.abandonMatchById(matchId, at, reason);
	}

	resolveRound(...args: Parameters<GameRepository['resolveRound']>): void {
		this.guard('resolveRound');
		this.inner.resolveRound(...args);
	}

	close(): void {
		this.inner.close();
	}
}

describe('SQLite persistence integration', () => {
	it('enforces pragmas and stores token hashes rather than raw tokens', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			// The repository owns the SQLite handle; PRAGMA checks inspect that same connection.
			const internalDb: unknown = Reflect.get(temp.repository, 'db');
			if (!(internalDb instanceof Database)) throw new Error('Expected SQLite repository database handle');
			expect(internalDb.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
			expect(internalDb.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
			expect(internalDb.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });

			const db = new Database(temp.path, { readonly: true });
			try {
				const rows = db
					.query('SELECT player_id, token_hash FROM participants WHERE match_id = ? ORDER BY role')
					.all(game.matchId) as Array<{ player_id: string; token_hash: string }>;
				expect(rows).toHaveLength(2);
				expect(rows[0]!.token_hash).toBe(
					createHash('sha256').update(game.tokens.get(game.roleAId)!).digest('hex')
				);
				expect(rows[1]!.token_hash).toBe(
					createHash('sha256').update(game.tokens.get(game.roleBId)!).digest('hex')
				);
				for (const row of rows) {
					expect(row.token_hash).toMatch(/^[a-f0-9]{64}$/);
					expect(row.token_hash).not.toBe(game.tokens.get(game.a.playerId));
					expect(row.token_hash).not.toBe(game.tokens.get(game.b.playerId));
				}
			} finally {
				db.close();
			}

			expect(() =>
				temp.repository.createStroke({
					matchId: game.matchId,
					strokeId: 'bad' as never,
					round: 1,
					kind: 'scribble',
					playerId: 'ghost' as PlayerId,
					firstPoint: { x: 0.5, y: 0.5, t: 0 },
					startedAt: T0,
					updatedAt: T0
				})
			).toThrow();
		} finally {
			temp.dispose();
		}
	});

	it('persists both rounds, keeps pre-reveal text private, swaps roles, and preserves old rows on play again', () => {
		const temp = createTempDatabase();
		const db = new Database(temp.path, { readonly: true });
		try {
			const game = createGame(temp.repository);
			const { engine, roleAId, roleBId, matchId, tokens } = game;
			const round1Category = game.snapA.match!.category!;

			const created = db.query('SELECT * FROM matches WHERE id = ?').get(matchId) as Record<
				string,
				unknown
			>;
			expect(created).toMatchObject({
				id: matchId,
				status: 'active',
				phase: 'matched',
				round: 1,
				round1_category: 'animal',
				round2_category: 'food'
			});

			const participants = db
				.query('SELECT * FROM participants WHERE match_id = ? ORDER BY role')
				.all(matchId) as Array<Record<string, unknown>>;
			expect(participants).toHaveLength(2);
			expect(participants[0]).toMatchObject({
				player_id: roleAId,
				role: 'A',
				alias: game.aliasA,
				joined_at: T0
			});
			expect(participants[1]).toMatchObject({
				player_id: roleBId,
				role: 'B',
				alias: game.aliasB,
				joined_at: T0
			});

			engine.tick(T0 + 100);
			expect(
				engine.handle(roleAId, { type: 'stroke_start', strokeId: 's1' as never, x: 0.123456, y: 0.987654 }, T0 + 110)
			).toEqual([]);
			expect(
				engine.handle(
					roleAId,
					{ type: 'stroke_points', strokeId: 's1' as never, points: [{ x: 0.3, y: 0.4 }] },
					T0 + 150
				)
			).toEqual([]);
			expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as never }, T0 + 190)).toEqual(
				[]
			);
			const scribbleStroke = db
				.query('SELECT * FROM strokes WHERE match_id = ? AND stroke_id = ?')
				.get(matchId, 's1') as Record<string, unknown>;
			expect(scribbleStroke).toMatchObject({
				match_id: matchId,
				stroke_id: 's1',
				round: 1,
				kind: 'scribble',
				player_id: roleAId,
				started_at: T0 + 110,
				updated_at: T0 + 190,
				ended_at: T0 + 190
			});
			const scribblePoints = (
				db
					.query(
						'SELECT points_json FROM stroke_batches WHERE match_id = ? AND stroke_id = ? ORDER BY seq ASC'
					)
					.all(matchId, 's1') as Array<{ points_json: string }>
			).flatMap((batch) => JSON.parse(batch.points_json) as unknown[]);
			expect(scribblePoints).toEqual([
				{ x: 0.1235, y: 0.9877, t: 10 },
				{ x: 0.3, y: 0.4, t: 50 }
			]);

			engine.tick(T0 + 300);
			expect(
				db.query('SELECT phase, round, phase_started_at, phase_deadline, updated_at FROM matches WHERE id = ?').get(matchId)
			).toEqual({
				phase: 'round1_draw',
				round: 1,
				phase_started_at: T0 + 300,
				phase_deadline: T0 + 600,
				updated_at: T0 + 300
			});

			const labelEffects = engine.handle(
				roleBId,
				{ type: 'label_submit', label: '  Zebra  ' },
				T0 + 350
			);
			expectValidEffects(labelEffects);
			expect(
				db.query('SELECT * FROM round_results WHERE match_id = ? AND round = 1').get(matchId)
			).toMatchObject({
				round: 1,
				category: round1Category,
				label_player_id: roleBId,
				label_text: 'Zebra',
				label_normalized: 'zebra',
				label_submitted_at: T0 + 350,
				outcome: null,
				resolved_at: null
			});

			const betEffects = engine.handle(
				roleAId,
				{ type: 'bet_submit', guess: '  zebra!  ' },
				T0 + 400
			);
			expectValidEffects(betEffects);
			expect(
				db.query('SELECT * FROM bets WHERE match_id = ? AND round = 1').get(matchId)
			).toMatchObject({
				player_id: roleAId,
				guess_text: 'zebra!',
				guess_normalized: 'zebra',
				outcome: null,
				submitted_at: T0 + 400,
				resolved_at: null
			});

			const preRevealA = engine.connect(tokens.get(roleAId)!, T0 + 450).snapshot;
			const preRevealB = engine.connect(tokens.get(roleBId)!, T0 + 450).snapshot;
			expect(JSON.stringify(preRevealA.match)).not.toContain('Zebra');
			expect(JSON.stringify(preRevealA.match)).not.toContain('"label":');
			expect(JSON.stringify(preRevealB.match)).not.toContain('zebra!');
			expect(JSON.stringify(preRevealB.match)).not.toContain('"guess":');
			expect(preRevealA.match!.roundResult).toBeNull();
			expect(preRevealB.match!.roundResult).toBeNull();
			expect(preRevealA.match!.completedRounds).toEqual([]);
			expect(preRevealA.match!.self.submission).toEqual({ submitted: true, text: 'zebra!' });
			expect(preRevealB.match!.self.submission).toEqual({ submitted: true, text: 'Zebra' });

			const toReveal1 = engine.tick(T0 + 600);
			expectValidEffects(toReveal1);
			const round1Result = {
				round: 1,
				category: round1Category,
				label: 'Zebra',
				guess: 'zebra!',
				outcome: 'correct'
			};
			const reveal1A = lastSnapshotFor(toReveal1, roleAId);
			const reveal1B = lastSnapshotFor(toReveal1, roleBId);
			expect(reveal1A.match!.roundResult).toEqual(round1Result);
			expect(reveal1B.match!.roundResult).toEqual(round1Result);
			expect(reveal1A.match!.completedRounds).toEqual([round1Result]);
			expect(reveal1A.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1']);
			expect(
				db.query('SELECT outcome, resolved_at, label_text, label_normalized FROM round_results WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({
				outcome: 'correct',
				resolved_at: T0 + 600,
				label_text: 'Zebra',
				label_normalized: 'zebra'
			});
			expect(
				db.query('SELECT outcome, resolved_at FROM bets WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({ outcome: 'correct', resolved_at: T0 + 600 });
			expect(
				db.query('SELECT phase, phase_started_at, phase_deadline FROM matches WHERE id = ?').get(matchId)
			).toEqual({
				phase: 'round1_reveal',
				phase_started_at: T0 + 600,
				phase_deadline: T0 + 1000
			});

			const revisionAtReveal = engine.connect(tokens.get(roleBId)!, T0 + 650).snapshot.revision;
			const lateLabel = engine.handle(
				roleBId,
				{ type: 'label_submit', label: 'LateLabel' },
				T0 + 650
			);
			const lateBet = engine.handle(
				roleAId,
				{ type: 'bet_submit', guess: 'LateGuess' },
				T0 + 650
			);
			expect(errorCodesFor(lateLabel, roleBId)).toEqual(['late_submission']);
			expect(errorCodesFor(lateBet, roleAId)).toEqual(['late_submission']);
			expect(engine.connect(tokens.get(roleBId)!, T0 + 650).snapshot.revision).toBe(
				revisionAtReveal
			);
			expect(
				(db.query('SELECT label_text FROM round_results WHERE match_id = ? AND round = 1').get(matchId) as { label_text: string })
					.label_text
			).toBe('Zebra');

			const toRound2 = engine.tick(T0 + 1000);
			expectValidEffects(toRound2);
			const round2A = lastSnapshotFor(toRound2, roleAId);
			const round2B = lastSnapshotFor(toRound2, roleBId);
			expect(round2A.match!.phase).toBe('round2_scribble');
			expect(round2A.match!.round).toBe(2);
			expect(round2A.match!.category).toBe('food');
			expect(round2A.match!.self.roundRole).toBe('B');
			expect(round2B.match!.self.roundRole).toBe('A');
			expect(round2A.match!.self.submission).toEqual({ submitted: false, text: null });
			expect(round2B.match!.self.submission).toEqual({ submitted: false, text: null });
			expect(round2A.match!.roundResult).toBeNull();
			expect(round2A.match!.completedRounds).toEqual([round1Result]);
			expect(round2A.match!.strokes).toEqual([]);
			expect(
				db.query('SELECT phase, round, round2_category FROM matches WHERE id = ?').get(matchId)
			).toEqual({ phase: 'round2_scribble', round: 2, round2_category: 'food' });
			expect(
				db.query('SELECT player_id, role FROM participants WHERE match_id = ? ORDER BY role').all(matchId)
			).toEqual([
				{ player_id: roleBId, role: 'A' },
				{ player_id: roleAId, role: 'B' }
			]);

			engine.tick(T0 + 1200);
			expect(
				errorCodesFor(engine.handle(roleAId, { type: 'label_submit', label: 'Moon' }, T0 + 1250), roleAId)
			).toEqual([]);
			expect(
				errorCodesFor(engine.handle(roleBId, { type: 'bet_submit', guess: 'sun' }, T0 + 1300), roleBId)
			).toEqual([]);
			expect(
				db.query('SELECT round, category, label_player_id, label_text FROM round_results WHERE match_id = ? AND round = 2').get(matchId)
			).toEqual({
				round: 2,
				category: 'food',
				label_player_id: roleAId,
				label_text: 'Moon'
			});
			expect(
				db.query('SELECT round, player_id, guess_text, guess_normalized FROM bets WHERE match_id = ? AND round = 2').get(matchId)
			).toEqual({
				round: 2,
				player_id: roleBId,
				guess_text: 'sun',
				guess_normalized: 'sun'
			});

			const toReveal2 = engine.tick(T0 + 1500);
			expectValidEffects(toReveal2);
			const round2Result = {
				round: 2,
				category: 'food',
				label: 'Moon',
				guess: 'sun',
				outcome: 'incorrect'
			};
			const reveal2A = lastSnapshotFor(toReveal2, roleAId);
			expect(reveal2A.match!.roundResult).toEqual(round2Result);
			expect(reveal2A.match!.completedRounds).toEqual([round1Result, round2Result]);

			const toComplete = engine.tick(T0 + 1900);
			expectValidEffects(toComplete);
			const completeA = lastSnapshotFor(toComplete, roleAId);
			const completeB = lastSnapshotFor(toComplete, roleBId);
			expect(completeA.match!.phase).toBe('complete');
			expect(completeA.match!.roundResult).toBeNull();
			expect(completeA.match!.completedRounds).toEqual([round1Result, round2Result]);
			expect(completeA.match!.self.submission).toEqual({ submitted: true, text: 'Moon' });
			expect(completeB.match!.self.submission).toEqual({ submitted: true, text: 'sun' });
			expect(
				db.query('SELECT status, phase, phase_deadline, completed_at, abandoned_reason FROM matches WHERE id = ?').get(matchId)
			).toEqual({
				status: 'complete',
				phase: 'complete',
				phase_deadline: null,
				completed_at: T0 + 1900,
				abandoned_reason: null
			});

			engine.handle(game.a.playerId, { type: 'queue_join' }, T0 + 2500);
			const requeueB = engine.handle(game.b.playerId, { type: 'queue_join' }, T0 + 2500);
			const freshA = lastSnapshotFor(requeueB, game.a.playerId);
			expect(freshA.match!.id).not.toBe(matchId);
			expect(freshA.match!.phase).toBe('matched');
			expect((db.query('SELECT COUNT(*) AS count FROM matches').get() as { count: number }).count).toBe(2);
			expect(
				(db.query('SELECT status FROM matches WHERE id = ?').get(matchId) as { status: string }).status
			).toBe('complete');
			expect((db.query('SELECT COUNT(*) AS count FROM participants').get() as { count: number }).count).toBe(4);
			expect((db.query('SELECT COUNT(*) AS count FROM round_results').get() as { count: number }).count).toBe(2);
			expect((db.query('SELECT COUNT(*) AS count FROM bets').get() as { count: number }).count).toBe(2);
			expect((db.query('SELECT COUNT(*) AS count FROM strokes').get() as { count: number }).count).toBe(1);
		} finally {
			db.close();
			temp.dispose();
		}
	});

	it('resolves correct, incorrect, no_label, and no_bet outcomes with precedence and single result rows', () => {
		const scenarios: Array<{
			label?: string;
			guess?: string;
			outcome: 'correct' | 'incorrect' | 'no_label' | 'no_bet';
			labelText: string | null;
			labelNormalized: string | null;
			guessText: string | null;
			guessNormalized: string | null;
		}> = [
			{
				guess: '  cat  ',
				outcome: 'no_label',
				labelText: null,
				labelNormalized: null,
				guessText: 'cat',
				guessNormalized: 'cat'
			},
			{
				outcome: 'no_label',
				labelText: null,
				labelNormalized: null,
				guessText: null,
				guessNormalized: null
			},
			{
				label: '  Cat  ',
				outcome: 'no_bet',
				labelText: 'Cat',
				labelNormalized: 'cat',
				guessText: null,
				guessNormalized: null
			},
			{
				label: '  Ice   Cream! ',
				guess: 'ICE CREAM',
				outcome: 'correct',
				labelText: 'Ice   Cream!',
				labelNormalized: 'ice cream',
				guessText: 'ICE CREAM',
				guessNormalized: 'ice cream'
			},
			{
				label: 'cat',
				guess: 'cats',
				outcome: 'incorrect',
				labelText: 'cat',
				labelNormalized: 'cat',
				guessText: 'cats',
				guessNormalized: 'cats'
			}
		];

		for (const scenario of scenarios) {
			const temp = createTempDatabase();
			try {
				const game = createGame(temp.repository);
				game.engine.tick(T0 + 300);
				if (scenario.label !== undefined) {
					expect(
						errorCodesFor(
							game.engine.handle(
								game.roleBId,
								{ type: 'label_submit', label: scenario.label },
								T0 + 350
							),
							game.roleBId
						)
					).toEqual([]);
				}
				if (scenario.guess !== undefined) {
					expect(
						errorCodesFor(
							game.engine.handle(
								game.roleAId,
								{ type: 'bet_submit', guess: scenario.guess },
								T0 + 400
							),
							game.roleAId
						)
					).toEqual([]);
				}
				const revealEffects = game.engine.tick(T0 + 600);
				expectValidEffects(revealEffects);
				const revealA = lastSnapshotFor(revealEffects, game.roleAId);
				const revealB = lastSnapshotFor(revealEffects, game.roleBId);
				const expectedResult = {
					round: 1,
					category: 'animal',
					label: scenario.labelText,
					guess: scenario.guessText,
					outcome: scenario.outcome
				};
				expect(revealA.match!.roundResult).toEqual(expectedResult);
				expect(revealB.match!.roundResult).toEqual(expectedResult);
				expect(revealA.match!.completedRounds).toEqual([expectedResult]);

				game.engine.tick(T0 + 650);
				const db = new Database(temp.path, { readonly: true });
				try {
					const results = db
						.query('SELECT * FROM round_results WHERE match_id = ? AND round = 1')
						.all(game.matchId) as Array<Record<string, unknown>>;
					expect(results).toHaveLength(1);
					expect(results[0]).toMatchObject({
						category: 'animal',
						label_player_id: scenario.labelText === null ? null : game.roleBId,
						label_text: scenario.labelText,
						label_normalized: scenario.labelNormalized,
						bet_player_id: game.roleAId,
						outcome: scenario.outcome,
						resolved_at: T0 + 600
					});
					const bets = db
						.query('SELECT * FROM bets WHERE match_id = ? AND round = 1')
						.all(game.matchId) as Array<Record<string, unknown>>;
					expect(bets).toHaveLength(1);
					expect(bets[0]).toMatchObject({
						player_id: game.roleAId,
						guess_text: scenario.guessText,
						guess_normalized: scenario.guessNormalized,
						outcome: scenario.outcome,
						resolved_at: T0 + 600
					});
				} finally {
					db.close();
				}
			} finally {
				temp.dispose();
			}
		}
	});

	it('restores label, bet, and reveal state on reconnect within grace while the clock runs', () => {
		const temp = createTempDatabase();
		const db = new Database(temp.path, { readonly: true });
		try {
			const { engine, roleAId, roleBId, matchId, tokens } = createGame(temp.repository);
			engine.tick(T0 + 300);
			engine.handle(roleBId, { type: 'label_submit', label: 'Nebula' }, T0 + 350);
			engine.handle(roleAId, { type: 'bet_submit', guess: 'guitar' }, T0 + 360);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'f1' as never, x: 0.2, y: 0.2 },
				T0 + 400
			);
			engine.handle(
				roleBId,
				{ type: 'stroke_points', strokeId: 'f1' as never, points: [{ x: 0.3, y: 0.3 }] },
				T0 + 450
			);
			const activeBefore = db
				.query('SELECT ended_at FROM strokes WHERE match_id = ? AND stroke_id = ?')
				.get(matchId, 'f1') as { ended_at: number | null };
			expect(activeBefore.ended_at).toBeNull();
			const activePoints = (
				db
					.query(
						'SELECT points_json FROM stroke_batches WHERE match_id = ? AND stroke_id = ? ORDER BY seq ASC'
					)
					.all(matchId, 'f1') as Array<{ points_json: string }>
			).flatMap((batch) => JSON.parse(batch.points_json) as unknown[]);
			expect(activePoints).toHaveLength(2);

			const disconnectEffects = engine.disconnect(roleBId, T0 + 500);
			expectValidEffects(disconnectEffects);
			const flushed = db
				.query('SELECT started_at, updated_at, ended_at FROM strokes WHERE match_id = ? AND stroke_id = ?')
				.get(matchId, 'f1') as {
				started_at: number;
				updated_at: number;
				ended_at: number | null;
			};
			expect(flushed).toMatchObject({
				started_at: T0 + 400,
				updated_at: T0 + 500,
				ended_at: T0 + 500
			});
			const flushedPoints = (
				db
					.query(
						'SELECT points_json FROM stroke_batches WHERE match_id = ? AND stroke_id = ? ORDER BY seq ASC'
					)
					.all(matchId, 'f1') as Array<{ points_json: string }>
			).flatMap((batch) => JSON.parse(batch.points_json) as unknown[]);
			expect(flushedPoints).toHaveLength(2);
			expect(engine.nextDeadline()).toBe(T0 + 600);

			const reconnect = engine.connect(tokens.get(roleBId)!, T0 + 700);
			expectValidEffects(reconnect.effects);
			const selfSnap = reconnect.snapshot;
			expect(selfSnap.serverNow).toBe(T0 + 700);
			expect(selfSnap.match!.phase).toBe('round1_reveal');
			expect(selfSnap.match!.phaseStartedAt).toBe(T0 + 600);
			expect(selfSnap.match!.phaseDeadline).toBe(T0 + 1000);
			expect(selfSnap.match!.self.submission).toEqual({ submitted: true, text: 'Nebula' });
			expect(selfSnap.match!.roundResult).toEqual({
				round: 1,
				category: 'animal',
				label: 'Nebula',
				guess: 'guitar',
				outcome: 'incorrect'
			});
			const opponentSnap = lastSnapshotFor(reconnect.effects, roleAId);
			expect(opponentSnap.match!.self.submission).toEqual({ submitted: true, text: 'guitar' });
			expect(opponentSnap.match!.roundResult).toEqual(selfSnap.match!.roundResult);
			expect(engine.nextDeadline()).toBe(T0 + 1000);

			expect(
				db.query('SELECT phase, round, phase_started_at, phase_deadline FROM matches WHERE id = ?').get(matchId)
			).toEqual({
				phase: 'round1_reveal',
				round: 1,
				phase_started_at: T0 + 600,
				phase_deadline: T0 + 1000
			});
			expect(
				db.query('SELECT label_text, outcome, resolved_at FROM round_results WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({ label_text: 'Nebula', outcome: 'incorrect', resolved_at: T0 + 600 });
			expect(
				db.query('SELECT guess_text, outcome, resolved_at FROM bets WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({ guess_text: 'guitar', outcome: 'incorrect', resolved_at: T0 + 600 });

			const toRound2 = engine.tick(T0 + 1000);
			expectValidEffects(toRound2);
			const round2 = lastSnapshotFor(toRound2, roleBId);
			expect(round2.match!.phase).toBe('round2_scribble');
			expect(round2.match!.self.submission).toEqual({ submitted: false, text: null });
			expect(round2.match!.roundResult).toBeNull();
			expect(round2.match!.completedRounds).toHaveLength(1);
		} finally {
			db.close();
			temp.dispose();
		}
	});

	it('keeps submitted labels, bets, and strokes in SQLite when a match is abandoned', () => {
		const temp = createTempDatabase();
		const db = new Database(temp.path, { readonly: true });
		try {
			const { engine, roleAId, roleBId, matchId, tokens } = createGame(temp.repository);
			const oldMatchId = matchId;
			engine.tick(T0 + 300);
			engine.handle(roleBId, { type: 'label_submit', label: '  Rose  ' }, T0 + 350);
			engine.handle(roleAId, { type: 'bet_submit', guess: ' tulip ' }, T0 + 360);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'f1' as never, x: 0.4, y: 0.4 },
				T0 + 400
			);
			engine.handle(
				roleBId,
				{ type: 'stroke_points', strokeId: 'f1' as never, points: [{ x: 0.5, y: 0.5 }] },
				T0 + 420
			);
			const disconnectEffects = engine.disconnect(roleBId, T0 + 450);
			expectValidEffects(disconnectEffects);
			const abandonedEffects = engine.tick(T0 + 950);
			expectValidEffects(abandonedEffects);
			const abandonSnap = lastSnapshotFor(abandonedEffects, roleAId);
			expect(abandonSnap.match!.phase).toBe('abandoned');
			expect(abandonSnap.match!.abandonedReason).toBe('disconnect');
			expect(abandonSnap.match!.phaseDeadline).toBeNull();
			expect(abandonSnap.match!.roundResult).toBeNull();

			expect(
				db.query('SELECT status, phase, round, abandoned_at, abandoned_reason, completed_at FROM matches WHERE id = ?').get(oldMatchId)
			).toEqual({
				status: 'abandoned',
				phase: 'abandoned',
				round: 1,
				abandoned_at: T0 + 950,
				abandoned_reason: 'disconnect',
				completed_at: null
			});
			expect(
				db.query('SELECT label_text, label_normalized, outcome, resolved_at FROM round_results WHERE match_id = ? AND round = 1').get(oldMatchId)
			).toEqual({
				label_text: 'Rose',
				label_normalized: 'rose',
				outcome: 'incorrect',
				resolved_at: T0 + 600
			});
			expect(
				db.query('SELECT guess_text, guess_normalized, outcome, resolved_at FROM bets WHERE match_id = ? AND round = 1').get(oldMatchId)
			).toEqual({
				guess_text: 'tulip',
				guess_normalized: 'tulip',
				outcome: 'incorrect',
				resolved_at: T0 + 600
			});
			const stroke = db
				.query('SELECT ended_at FROM strokes WHERE match_id = ? AND stroke_id = ?')
				.get(oldMatchId, 'f1') as { ended_at: number | null };
			expect(stroke.ended_at).toBe(T0 + 450);
			const strokePoints = (
				db
					.query(
						'SELECT points_json FROM stroke_batches WHERE match_id = ? AND stroke_id = ? ORDER BY seq ASC'
					)
					.all(oldMatchId, 'f1') as Array<{ points_json: string }>
			).flatMap((batch) => JSON.parse(batch.points_json) as unknown[]);
			expect(strokePoints).toHaveLength(2);

			const requeueA = engine.handle(roleAId, { type: 'queue_join' }, T0 + 1500);
			expectValidEffects(requeueA);
			engine.connect(tokens.get(roleBId)!, T0 + 1500);
			const requeueB = engine.handle(roleBId, { type: 'queue_join' }, T0 + 1500);
			const fresh = lastSnapshotFor(requeueB, roleAId);
			expect(fresh.match!.id).not.toBe(oldMatchId);
			expect(
				(db.query('SELECT COUNT(*) AS count FROM round_results WHERE match_id = ?').get(oldMatchId) as { count: number }).count
			).toBe(1);
		} finally {
			db.close();
			temp.dispose();
		}
	});

	it('abandons during draw before reveal when grace expires and keeps pending submissions and stroke points', () => {
		const temp = createTempDatabase();
		const db = new Database(temp.path, { readonly: true });
		try {
			const { engine, roleAId, roleBId, matchId } = createGame(temp.repository, {
				reconnectGraceMs: 100
			});
			engine.tick(T0 + 300);
			expect(
				errorCodesFor(engine.handle(roleBId, { type: 'label_submit', label: 'PendingLabel' }, T0 + 350), roleBId)
			).toEqual([]);
			expect(
				errorCodesFor(engine.handle(roleAId, { type: 'bet_submit', guess: 'pendingguess' }, T0 + 360), roleAId)
			).toEqual([]);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'f1' as never, x: 0.25, y: 0.25 },
				T0 + 400
			);
			engine.handle(
				roleBId,
				{ type: 'stroke_points', strokeId: 'f1' as never, points: [{ x: 0.75, y: 0.75 }] },
				T0 + 420
			);
			expect(errorCodesFor(engine.disconnect(roleBId, T0 + 430), roleBId)).toEqual([]);
			const abandonedEffects = engine.tick(T0 + 530);
			expectValidEffects(abandonedEffects);
			const abandonSnap = lastSnapshotFor(abandonedEffects, roleAId);
			expect(abandonSnap.match!.phase).toBe('abandoned');
			expect(abandonSnap.match!.abandonedReason).toBe('disconnect');
			expect(abandonSnap.match!.roundResult).toBeNull();

			expect(
				db.query('SELECT status, phase, abandoned_at, abandoned_reason, completed_at FROM matches WHERE id = ?').get(matchId)
			).toEqual({
				status: 'abandoned',
				phase: 'abandoned',
				abandoned_at: T0 + 530,
				abandoned_reason: 'disconnect',
				completed_at: null
			});
			expect(
				db.query('SELECT label_text, label_normalized, outcome, resolved_at FROM round_results WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({
				label_text: 'PendingLabel',
				label_normalized: 'pendinglabel',
				outcome: null,
				resolved_at: null
			});
			expect(
				db.query('SELECT guess_text, guess_normalized, outcome, resolved_at FROM bets WHERE match_id = ? AND round = 1').get(matchId)
			).toEqual({
				guess_text: 'pendingguess',
				guess_normalized: 'pendingguess',
				outcome: null,
				resolved_at: null
			});
			const stroke = db
				.query('SELECT started_at, updated_at, ended_at FROM strokes WHERE match_id = ? AND stroke_id = ?')
				.get(matchId, 'f1') as {
				started_at: number;
				updated_at: number;
				ended_at: number | null;
			};
			expect(stroke).toMatchObject({
				started_at: T0 + 400,
				updated_at: T0 + 430,
				ended_at: T0 + 430
			});
			const strokePoints = (
				db
					.query(
						'SELECT points_json FROM stroke_batches WHERE match_id = ? AND stroke_id = ? ORDER BY seq ASC'
					)
					.all(matchId, 'f1') as Array<{ points_json: string }>
			).flatMap((batch) => JSON.parse(batch.points_json) as unknown[]);
			expect(strokePoints).toEqual([
				{ x: 0.25, y: 0.25, t: 100 },
				{ x: 0.75, y: 0.75, t: 120 }
			]);
		} finally {
			db.close();
			temp.dispose();
		}
	});

	it('moves the match to abandoned persistence and surfaces persistence_failed when repository calls fail', () => {
		const dir = mkdtempSync(join(tmpdir(), 'doodle-db-fail-'));
		const path = join(dir, 'doodle-test.db');
		const inner = openGameRepository(path);
		const flaky = new FlakyRepository(inner);
		try {
			const game = createGame(flaky);
			const { engine, roleAId, roleBId, matchId } = game;
			engine.tick(T0 + 300);
			flaky.failOn = 'saveLabel';
			const failedSubmit = engine.handle(
				roleBId,
				{ type: 'label_submit', label: 'LostLabel' },
				T0 + 350
			);
			expectValidEffects(failedSubmit);
			const snapA = lastSnapshotFor(failedSubmit, roleAId);
			const snapB = lastSnapshotFor(failedSubmit, roleBId);
			expect(snapA.match!.phase).toBe('abandoned');
			expect(snapA.match!.abandonedReason).toBe('persistence');
			expect(snapA.match!.phaseDeadline).toBeNull();
			expect(snapB.match!.phase).toBe('abandoned');
			expect(snapB.match!.abandonedReason).toBe('persistence');
			expect(snapB.match!.self.submission).toEqual({ submitted: false, text: null });
			expect(errorCodesFor(failedSubmit, roleAId)).toContain('persistence_failed');
			expect(errorCodesFor(failedSubmit, roleBId)).toContain('persistence_failed');
			expect(JSON.stringify(failedSubmit)).not.toContain('LostLabel');
			expect(engine.nextDeadline()).toBeNull();

			const db = new Database(path, { readonly: true });
			try {
				expect(
					db.query('SELECT status, phase, phase_deadline, abandoned_at, abandoned_reason FROM matches WHERE id = ?').get(matchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					phase_deadline: null,
					abandoned_at: T0 + 350,
					abandoned_reason: 'persistence'
				});
				expect(
					(db.query('SELECT COUNT(*) AS count FROM round_results WHERE match_id = ?').get(matchId) as { count: number }).count
				).toBe(0);
			} finally {
				db.close();
			}

			engine.connect(game.a.token, T0 + 1000);
			engine.connect(game.b.token, T0 + 1000);
			const requeueA = engine.handle(game.a.playerId, { type: 'queue_join' }, T0 + 1000);
			expectValidEffects(requeueA);
			const requeueB = engine.handle(game.b.playerId, { type: 'queue_join' }, T0 + 1000);
			expectValidEffects(requeueB);
			const secondMatchId = lastSnapshotFor(requeueB, game.a.playerId).match!.id;
			expect(secondMatchId).not.toBe(matchId);

			engine.tick(T0 + 1300);
			engine.handle(game.roleBId, { type: 'label_submit', label: 'Moon' }, T0 + 1350);
			engine.handle(game.roleAId, { type: 'bet_submit', guess: 'moon' }, T0 + 1360);
			flaky.failOn = 'resolveRound';
			const failedReveal = engine.tick(T0 + 1600);
			expectValidEffects(failedReveal);
			const failedSnap = lastSnapshotFor(failedReveal, game.roleAId);
			expect(failedSnap.match!.phase).toBe('abandoned');
			expect(failedSnap.match!.abandonedReason).toBe('persistence');
			expect(failedSnap.match!.roundResult).toBeNull();
			expect(errorCodesFor(failedReveal, game.a.playerId)).toContain('persistence_failed');
			expect(errorCodesFor(failedReveal, game.b.playerId)).toContain('persistence_failed');

			const db2 = new Database(path, { readonly: true });
			try {
				expect(
					db2.query('SELECT status, phase, abandoned_at, abandoned_reason FROM matches WHERE id = ?').get(secondMatchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					abandoned_at: T0 + 1600,
					abandoned_reason: 'persistence'
				});
			} finally {
				db2.close();
			}
		} finally {
			flaky.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('creates one immutable clip at completion with both rounds and no private identifiers', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const { engine, roleAId, roleBId, matchId, tokens, aliasA, aliasB, snapA } = game;

			engine.tick(T0 + 100);
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'r1s' as never, x: 0.2, y: 0.2 },
				T0 + 110
			);
			engine.handle(
				roleAId,
				{ type: 'stroke_points', strokeId: 'r1s' as never, points: [{ x: 0.3, y: 0.4 }] },
				T0 + 130
			);
			engine.handle(roleAId, { type: 'stroke_end', strokeId: 'r1s' as never }, T0 + 150);
			engine.tick(T0 + 300);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'r1f' as never, x: 0.5, y: 0.5 },
				T0 + 350
			);
			engine.handle(roleBId, { type: 'stroke_end', strokeId: 'r1f' as never }, T0 + 380);
			engine.handle(roleBId, { type: 'label_submit', label: 'Cat' }, T0 + 400);
			engine.handle(roleAId, { type: 'bet_submit', guess: 'cat' }, T0 + 420);
			engine.tick(T0 + 600);
			engine.tick(T0 + 1000);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'r2s' as never, x: 0.6, y: 0.6 },
				T0 + 1100
			);
			engine.handle(roleBId, { type: 'stroke_end', strokeId: 'r2s' as never }, T0 + 1150);
			engine.tick(T0 + 1200);
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'r2f' as never, x: 0.7, y: 0.7 },
				T0 + 1250
			);
			engine.handle(roleAId, { type: 'stroke_end', strokeId: 'r2f' as never }, T0 + 1280);
			engine.handle(roleAId, { type: 'label_submit', label: 'Moon' }, T0 + 1300);
			engine.handle(roleBId, { type: 'bet_submit', guess: 'sun' }, T0 + 1320);
			engine.tick(T0 + 1500);

			const toComplete = engine.tick(T0 + 1900);
			expectValidEffects(toComplete);
			const completeA = lastSnapshotFor(toComplete, roleAId);
			const completeB = lastSnapshotFor(toComplete, roleBId);
			expect(completeA.match!.phase).toBe('complete');
			expect(completeA.match!.clip).toEqual({ id: 'clip_1' });
			expect(completeB.match!.clip).toEqual(completeA.match!.clip);

			const db = new Database(temp.path, { readonly: true });
			try {
				const clipRows = db
					.query('SELECT * FROM clips WHERE match_id = ?')
					.all(matchId) as Array<{
					id: string;
					match_id: string;
					payload_json: string;
					created_at: number;
				}>;
				expect(clipRows).toHaveLength(1);
				const row = clipRows[0]!;
				expect(row).toMatchObject({
					id: 'clip_1',
					match_id: matchId,
					created_at: T0 + 1900
				});
				expect(
					db.query('SELECT completed_at FROM matches WHERE id = ?').get(matchId)
				).toEqual({ completed_at: T0 + 1900 });

				const payload = parseClipPayload(row.payload_json);
				expect(payload).not.toBeNull();
				expect(payload!.version).toBe(CLIP_VERSION);
				expect(payload!.rounds[0]).toMatchObject({
					round: 1,
					scribblerAlias: aliasA,
					finisherAlias: aliasB,
					durations: { scribbleMs: 200, drawMs: 300 },
					result: {
						round: 1,
						category: snapA.match!.category,
						label: 'Cat',
						guess: 'cat',
						outcome: 'correct'
					}
				});
				expect(payload!.rounds[0]!.strokes.map((stroke) => stroke.id)).toEqual(['r1s', 'r1f']);
				expect(payload!.rounds[1]).toMatchObject({
					round: 2,
					scribblerAlias: aliasB,
					finisherAlias: aliasA,
					durations: { scribbleMs: 200, drawMs: 300 },
					result: {
						round: 2,
						category: 'food',
						label: 'Moon',
						guess: 'sun',
						outcome: 'incorrect'
					}
				});
				expect(payload!.rounds[1]!.strokes.map((stroke) => stroke.id)).toEqual(['r2s', 'r2f']);

				for (const secret of [
					matchId,
					roleAId,
					roleBId,
					tokens.get(roleAId)!,
					tokens.get(roleBId)!
				]) {
					expect(row.payload_json).not.toContain(secret);
				}
			} finally {
				db.close();
			}
		} finally {
			temp.dispose();
		}
	});

	it('abandons without a clip when clip persistence fails at completion', () => {
		const temp = createTempDatabase();
		const flaky = new FlakyRepository(temp.repository);
		try {
			const game = createGame(flaky);
			const { engine, roleAId, roleBId, matchId } = game;
			engine.tick(T0 + 1500);
			flaky.failOn = 'saveMatch';
			const toComplete = engine.tick(T0 + 1900);
			expectValidEffects(toComplete);
			const completeA = lastSnapshotFor(toComplete, roleAId);
			const completeB = lastSnapshotFor(toComplete, roleBId);
			expect(completeA.match!.phase).toBe('abandoned');
			expect(completeA.match!.abandonedReason).toBe('persistence');
			expect(completeA.match!.clip).toBeNull();
			expect(completeB.match!.phase).toBe('abandoned');
			expect(completeB.match!.clip).toBeNull();
			expect(errorCodesFor(toComplete, roleAId)).toContain('persistence_failed');
			expect(errorCodesFor(toComplete, roleBId)).toContain('persistence_failed');

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query(
							'SELECT status, phase, completed_at, abandoned_at, abandoned_reason FROM matches WHERE id = ?'
						)
						.get(matchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					completed_at: null,
					abandoned_at: T0 + 1900,
					abandoned_reason: 'persistence'
				});
				const clipCount = db.query('SELECT COUNT(*) AS count FROM clips').get() as {
					count: number;
				};
				expect(clipCount.count).toBe(0);
			});
		} finally {
			flaky.close();
			temp.dispose();
		}
	});

	it('resumes a live match across restart, closes open strokes, and completes with a clip', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const { engine, roleAId, roleBId, matchId, tokens, aliasA, aliasB } = game;
			engine.tick(T0 + 100);
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 's1' as never, x: 0.1, y: 0.2 },
				T0 + 110
			);
			engine.handle(
				roleAId,
				{ type: 'stroke_points', strokeId: 's1' as never, points: [{ x: 0.2, y: 0.3 }] },
				T0 + 130
			);
			engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as never }, T0 + 150);
			engine.tick(T0 + 300);
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'f1' as never, x: 0.4, y: 0.5 },
				T0 + 350
			);
			engine.handle(
				roleBId,
				{ type: 'stroke_points', strokeId: 'f1' as never, points: [{ x: 0.6, y: 0.7 }] },
				T0 + 380
			);
			engine.handle(roleBId, { type: 'label_submit', label: 'Cat' }, T0 + 390);
			engine.handle(roleAId, { type: 'bet_submit', guess: 'cat' }, T0 + 400);

			const restartedRepo = temp.reopen();
			const restarted = createRestartedEngine(restartedRepo);
			restarted.recover(T0 + 450);
			expect(restarted.nextDeadline()).toBe(T0 + 600);

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query(
							'SELECT ended_at, updated_at FROM strokes WHERE match_id = ? AND stroke_id = ?'
						)
						.get(matchId, 'f1')
				).toEqual({ ended_at: T0 + 380, updated_at: T0 + 380 });
			});

			const connA = restarted.connect(tokens.get(roleAId)!, T0 + 460);
			const connB = restarted.connect(tokens.get(roleBId)!, T0 + 470);
			expectValidEffects(connA.effects);
			expectValidEffects(connB.effects);
			expect(connA.snapshot.match).not.toBeNull();
			expect(connA.snapshot.match!.id).toBe(matchId);
			expect(connA.snapshot.match!.phase).toBe('round1_draw');
			expect(connA.snapshot.match!.round).toBe(1);
			expect(connA.snapshot.match!.category).toBe('animal');
			expect(connA.snapshot.match!.phaseDeadline).toBe(T0 + 600);
			expect(connA.snapshot.match!.self).toMatchObject({ alias: aliasA, roundRole: 'A' });
			expect(connB.snapshot.match!.self).toMatchObject({ alias: aliasB, roundRole: 'B' });
			expect(connA.snapshot.match!.self.submission).toEqual({ submitted: true, text: 'cat' });
			expect(connB.snapshot.match!.self.submission).toEqual({ submitted: true, text: 'Cat' });
			expect(connA.snapshot.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
			expect(connB.snapshot.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);

			restarted.tick(T0 + 600);
			restarted.tick(T0 + 1000);
			restarted.tick(T0 + 1200);
			expect(
				errorCodesFor(
					restarted.handle(roleAId, { type: 'label_submit', label: 'Moon' }, T0 + 1300),
					roleAId
				)
			).toEqual([]);
			expect(
				errorCodesFor(
					restarted.handle(roleBId, { type: 'bet_submit', guess: 'sun' }, T0 + 1320),
					roleBId
				)
			).toEqual([]);
			restarted.tick(T0 + 1500);
			const completed = restarted.tick(T0 + 1900);
			expectValidEffects(completed);
			const done = lastSnapshotFor(completed, roleAId);
			expect(done.match!.phase).toBe('complete');
			expect(done.match!.clip).toEqual({ id: 'restart_clip_1' });

			const clip = readClip('restart_clip_1', temp.path);
			expect(clip).not.toBeNull();
			expect(clip!.rounds[0]).toMatchObject({
				scribblerAlias: aliasA,
				finisherAlias: aliasB
			});
			expect(clip!.rounds[1]).toMatchObject({
				scribblerAlias: aliasB,
				finisherAlias: aliasA
			});
			expect(clip!.rounds[0]!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
		} finally {
			temp.dispose();
		}
	});

	it('sweeps active matches whose deadline expired during downtime', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository, { readyMs: 3000 });
			temp.reopen();
			const restarted = createRestartedEngine(temp.repository, { readyMs: 3000 });
			restarted.recover(T0 + 4000);

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query(
							'SELECT status, phase, phase_deadline, abandoned_at, abandoned_reason, completed_at FROM matches WHERE id = ?'
						)
						.get(game.matchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					phase_deadline: null,
					abandoned_at: T0 + 4000,
					abandoned_reason: 'disconnect',
					completed_at: null
				});
				const clipCount = db
					.query('SELECT COUNT(*) AS count FROM clips WHERE match_id = ?')
					.get(game.matchId) as { count: number };
				expect(clipCount.count).toBe(0);
			});

			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 4100);
			expectValidEffects(reconnect.effects);
			expect(reconnect.snapshot.match!.id).toBe(game.matchId);
			expect(reconnect.snapshot.match!.phase).toBe('abandoned');
			expect(reconnect.snapshot.match!.abandonedReason).toBe('disconnect');
			expect(reconnect.snapshot.match!.phaseDeadline).toBeNull();
			expect(reconnect.snapshot.match!.self.alias).toBe(game.aliasA);
		} finally {
			temp.dispose();
		}
	});

	it('sweeps an expired active record when lazily restored without boot recovery', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository, { readyMs: 3000 });
			temp.reopen();
			const restarted = createRestartedEngine(temp.repository, { readyMs: 3000 });
			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 3100);
			expectValidEffects(reconnect.effects);
			expect(reconnect.snapshot.match!.phase).toBe('abandoned');
			expect(reconnect.snapshot.match!.abandonedReason).toBe('disconnect');
			expect(reconnect.snapshot.match!.phaseDeadline).toBeNull();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query(
							'SELECT status, phase, abandoned_at, abandoned_reason FROM matches WHERE id = ?'
						)
						.get(game.matchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					abandoned_at: T0 + 3100,
					abandoned_reason: 'disconnect'
				});
			});
		} finally {
			temp.dispose();
		}
	});

	it('abandons a recovered match at reconnect grace expiry and resumes before it', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository, { readyMs: 3000 });
			temp.reopen();
			const restarted = createRestartedEngine(temp.repository, { readyMs: 3000 });
			restarted.recover(T0 + 1000);
			expect(restarted.nextDeadline()).toBe(T0 + 1500);

			const reconnectA = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 1100);
			expectValidEffects(reconnectA.effects);
			expect(reconnectA.snapshot.match!.phase).toBe('matched');
			expect(reconnectA.snapshot.match!.id).toBe(game.matchId);
			expect(restarted.nextDeadline()).toBe(T0 + 1500);

			const expired = restarted.tick(T0 + 1500);
			expectValidEffects(expired);
			const snapA = lastSnapshotFor(expired, game.roleAId);
			const snapB = lastSnapshotFor(expired, game.roleBId);
			expect(snapA.match!.phase).toBe('abandoned');
			expect(snapA.match!.abandonedReason).toBe('disconnect');
			expect(snapA.match!.phaseDeadline).toBeNull();
			expect(snapB.match!.phase).toBe('abandoned');
			expect(restarted.nextDeadline()).toBeNull();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query(
							'SELECT status, phase, abandoned_at, abandoned_reason FROM matches WHERE id = ?'
						)
						.get(game.matchId)
				).toEqual({
					status: 'abandoned',
					phase: 'abandoned',
					abandoned_at: T0 + 1500,
					abandoned_reason: 'disconnect'
				});
			});

			const reconnectB = restarted.connect(game.tokens.get(game.roleBId)!, T0 + 1600);
			expectValidEffects(reconnectB.effects);
			expect(reconnectB.snapshot.match!.phase).toBe('abandoned');
		} finally {
			temp.dispose();
		}
	});

	it('lazily restores completed matches and reads their clips after a restart', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const completedEffects = game.engine.tick(T0 + 1900);
			expectValidEffects(completedEffects);
			const completed = lastSnapshotFor(completedEffects, game.roleAId);
			expect(completed.match!.phase).toBe('complete');
			const clipId = completed.match!.clip!.id;

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 5000);
			expectValidEffects(reconnect.effects);
			expect(reconnect.snapshot.self.playerId).toBe(game.roleAId);
			const match = reconnect.snapshot.match!;
			expect(match.id).toBe(game.matchId);
			expect(match.phase).toBe('complete');
			expect(match.self.alias).toBe(game.aliasA);
			expect(match.self.roundRole).toBe('B');
			expect(match.clip).toEqual({ id: clipId });
			expect(match.completedRounds).toHaveLength(2);
			expect(match.completedRounds.map((round) => round.outcome)).toEqual(['no_label', 'no_label']);

			const clip = readClip(clipId, temp.path);
			expect(clip).not.toBeNull();
			expect(clip!.rounds).toHaveLength(2);
			expect(readClip('missing', temp.path)).toBeNull();
			expect(readClip('bad id!', temp.path)).toBeNull();

			const reconnectB = restarted.connect(game.tokens.get(game.roleBId)!, T0 + 5100);
			expectValidEffects(reconnectB.effects);
			expect(reconnectB.snapshot.match!.id).toBe(game.matchId);
			expect(reconnectB.snapshot.match!.clip).toEqual({ id: clipId });
			expect(reconnectB.snapshot.self.playerId).toBe(game.roleBId);
		} finally {
			temp.dispose();
		}
	});

	it('restores each token to its latest match when players have separate later matches', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const { engine, roleAId, roleBId, matchId: match1Id, tokens } = game;
			const firstComplete = engine.tick(T0 + 1900);
			expectValidEffects(firstComplete);
			const clip1 = lastSnapshotFor(firstComplete, roleAId).match!.clip!.id;

			const c = engine.connect(undefined, T0 + 2000);
			expectValidEffects(engine.handle(roleBId, { type: 'queue_join' }, T0 + 2000));
			const cQueue = engine.handle(c.playerId, { type: 'queue_join' }, T0 + 2000);
			expectValidEffects(cQueue);
			const match2Id = lastSnapshotFor(cQueue, roleBId).match!.id;
			expect(match2Id).not.toBe(match1Id);

			const secondComplete = engine.tick(T0 + 4000);
			expectValidEffects(secondComplete);
			const clip2 = lastSnapshotFor(secondComplete, roleBId).match!.clip!.id;
			expect(clip2).not.toBe(clip1);

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);

			const aRestored = restarted.connect(tokens.get(roleAId)!, T0 + 5000);
			expectValidEffects(aRestored.effects);
			expect(aRestored.snapshot.match!.id).toBe(match1Id);
			expect(aRestored.snapshot.match!.clip).toEqual({ id: clip1 });

			const bRestored = restarted.connect(tokens.get(roleBId)!, T0 + 5100);
			expectValidEffects(bRestored.effects);
			expect(bRestored.snapshot.match!.id).toBe(match2Id);
			expect(bRestored.snapshot.match!.clip).toEqual({ id: clip2 });

			const cRestored = restarted.connect(c.token, T0 + 5200);
			expectValidEffects(cRestored.effects);
			expect(cRestored.snapshot.match!.id).toBe(match2Id);
			expect(cRestored.snapshot.match!.clip).toEqual({ id: clip2 });
		} finally {
			temp.dispose();
		}
	});

	it('persists clips in saveMatch and serves recovery reads and public clip reads', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const activeIds = temp.repository.listActiveMatchIds();
			expect(activeIds).toHaveLength(1);
			expect(activeIds[0]).toBe(game.matchId);
			const active = [temp.repository.loadMatchState(game.matchId)];
			expect(active[0]!.participants.map((participant) => participant.role)).toEqual(['A', 'B']);
			expect(active[0]!.participants.map((participant) => participant.alias)).toEqual([
				game.aliasA,
				game.aliasB
			]);
			expect(active[0]!.rounds).toEqual([
				{ round: 1, category: 'animal', label: null, bet: null, resolution: null },
				{ round: 2, category: 'food', label: null, bet: null, resolution: null }
			]);
			expect(active[0]!.clipId).toBeNull();

			const tokenHashA = createHash('sha256').update(game.tokens.get(game.roleAId)!).digest('hex');
			const tokenHashB = createHash('sha256').update(game.tokens.get(game.roleBId)!).digest('hex');
			expect(temp.repository.findLatestMatchIdByTokenHash(tokenHashA)).toBe(game.matchId);
			expect(temp.repository.findLatestMatchIdByTokenHash(tokenHashB)).toBe(game.matchId);
			expect(temp.repository.findLatestMatchIdByTokenHash('missing')).toBeNull();

			const completed = {
				...active[0]!.match,
				status: 'complete' as const,
				phase: 'complete' as const,
				phaseDeadline: null,
				completedAt: T0 + 1000,
				updatedAt: T0 + 1000
			};
			const payload = sampleClipPayload();
			temp.repository.saveMatch(completed, undefined, {
				id: 'clip_test' as ClipId,
				matchId: game.matchId,
				payload,
				createdAt: T0 + 1000
			});

			expect(temp.repository.listActiveMatchIds()).toEqual([]);
			const found = temp.repository.loadMatchState(
				temp.repository.findLatestMatchIdByTokenHash(tokenHashA)!
			);
			expect(found?.match.status).toBe('complete');
			expect(found?.clipId).toBe('clip_test');
			expect(readClip('clip_test', temp.path)).toEqual(payload);
			expect(readClip('missing', temp.path)).toBeNull();
			expect(readClip('bad id!', temp.path)).toBeNull();
			expect(readClip('clip_test', join(temp.path, 'missing.db'))).toBeNull();
		} finally {
			temp.dispose();
		}
	});

	it('isolates a corrupt active match during boot recovery and restores the valid one', () => {
		const temp = createTempDatabase();
		try {
			const good = createGame(temp.repository);
			let badCounter = 0;
			const bad = createGame(temp.repository, { newId: () => `badid_${++badCounter}` });
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query('DELETE FROM participants WHERE match_id = ? AND player_id = ?')
					.run(bad.matchId, bad.roleAId);
			} finally {
				corrupt.close();
			}

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			expect(() => restarted.recover(T0 + 50)).not.toThrow();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(bad.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(good.matchId)
				).toEqual({ status: 'active', phase: 'matched', abandoned_reason: null });
			});

			const reconnect = restarted.connect(good.tokens.get(good.roleAId)!, T0 + 60);
			expect(reconnect.snapshot.match!.id).toBe(good.matchId);
			expect(reconnect.snapshot.match!.phase).toBe('matched');
		} finally {
			temp.dispose();
		}
	});

	it('isolates a corrupt stroke payload during boot recovery', () => {
		const temp = createTempDatabase();
		try {
			const good = createGame(temp.repository);
			let badCounter = 0;
			const bad = createGame(temp.repository, { newId: () => `badid_${++badCounter}` });
			bad.engine.handle(
				bad.roleAId,
				{ type: 'stroke_start', strokeId: 'bad1' as never, x: 0.2, y: 0.2 },
				T0 + 150
			);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query("UPDATE stroke_batches SET points_json = 'not-json{{{' WHERE match_id = ?")
					.run(bad.matchId);
			} finally {
				corrupt.close();
			}

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			expect(() => restarted.recover(T0 + 50)).not.toThrow();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(bad.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
				expect(
					db.query('SELECT status FROM matches WHERE id = ?').get(good.matchId)
				).toEqual({ status: 'active' });
			});
		} finally {
			temp.dispose();
		}
	});

	it('abandons wrong-shaped persisted stroke points during boot recovery', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			game.engine.tick(T0 + 100);
			game.engine.handle(
				game.roleAId,
				{ type: 'stroke_start', strokeId: 'shape1' as never, x: 0.2, y: 0.2 },
				T0 + 150
			);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query("UPDATE stroke_batches SET points_json = ? WHERE match_id = ?")
					.run('[{"x":"BAD","y":0.2,"t":0}]', game.matchId);
			} finally {
				corrupt.close();
			}

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			expect(() => restarted.recover(T0 + 200)).not.toThrow();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(game.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
			});

			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 300);
			expect(reconnect.snapshot.match!.phase).toBe('abandoned');
			expect(reconnect.snapshot.match!.abandonedReason).toBe('persistence');
			expect(reconnect.snapshot.match!.strokes).toEqual([]);
			expect(reconnect.playerId).toBe(game.roleAId);
			expectValidEffects([{
				target: game.roleAId,
				message: { type: 'welcome', protocol: 3, token: game.tokens.get(game.roleAId)!, snapshot: reconnect.snapshot }
			}]);
		} finally {
			temp.dispose();
		}
	});

	it('returns an abandoned snapshot for bad persisted stroke JSON on lazy restore', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			game.engine.tick(T0 + 100);
			game.engine.handle(
				game.roleAId,
				{ type: 'stroke_start', strokeId: 'lazy1' as never, x: 0.2, y: 0.2 },
				T0 + 150
			);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query("UPDATE stroke_batches SET points_json = 'not-json{{{' WHERE match_id = ?")
					.run(game.matchId);
			} finally {
				corrupt.close();
			}

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			const reconnect = restarted.connect(game.tokens.get(game.roleBId)!, T0 + 200);
			expect(reconnect.playerId).toBe(game.roleBId);
			expect(reconnect.snapshot.match!.phase).toBe('abandoned');
			expect(reconnect.snapshot.match!.abandonedReason).toBe('persistence');
			expect(reconnect.snapshot.match!.strokes).toEqual([]);
			expect(reconnect.snapshot.self.playerId).toBe(game.roleBId);

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(game.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
			});
		} finally {
			temp.dispose();
		}
	});

	it('rejects an unknown persisted phase at recovery instead of restoring it', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query("UPDATE matches SET phase = 'bogus_phase' WHERE id = ?")
					.run(game.matchId);
			} finally {
				corrupt.close();
			}

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			expect(() => restarted.recover(T0 + 100)).not.toThrow();

			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(game.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
			});

			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 200);
			expect(restarted.nextDeadline()).toBeNull();
			expect(reconnect.snapshot.match!.phase).toBe('abandoned');
		} finally {
			temp.dispose();
		}
	});

	it('abandons invalid active states on lazy restore instead of orphaning them', () => {
		const temp = createTempDatabase();
		try {
			const sameRole = createGame(temp.repository);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query('UPDATE participants SET role = ? WHERE match_id = ? AND player_id = ?')
					.run('A', sameRole.matchId, sameRole.roleBId);
			} finally {
				corrupt.close();
			}
			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			const reconnect = restarted.connect(sameRole.tokens.get(sameRole.roleAId)!, T0 + 100);
			expect(reconnect.snapshot.match).toBeNull();
			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(sameRole.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
			});

			const nullDeadline = createGame(temp.repository);
			const corrupt2 = new Database(temp.path);
			try {
				corrupt2
					.query('UPDATE matches SET phase_deadline = NULL WHERE id = ?')
					.run(nullDeadline.matchId);
			} finally {
				corrupt2.close();
			}
			const restarted2 = createRestartedEngine(temp.repository);
			const reconnect2 = restarted2.connect(
				nullDeadline.tokens.get(nullDeadline.roleAId)!,
				T0 + 100
			);
			expect(reconnect2.snapshot.match!.phase).toBe('abandoned');
			expect(reconnect2.snapshot.match!.abandonedReason).toBe('persistence');
			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, abandoned_reason FROM matches WHERE id = ?')
						.get(nullDeadline.matchId)
				).toEqual({ status: 'abandoned', abandoned_reason: 'persistence' });
			});
		} finally {
			temp.dispose();
		}
	});

	it('abandons a structurally corrupt latest match on lazy restore', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository);
			const corrupt = new Database(temp.path);
			try {
				corrupt
					.query('DELETE FROM participants WHERE match_id = ? AND player_id = ?')
					.run(game.matchId, game.roleBId);
			} finally {
				corrupt.close();
			}
			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			const reconnect = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 100);
			expect(reconnect.snapshot.match).toBeNull();
			withReadonlyDatabase(temp.path, (db) => {
				expect(
					db
						.query('SELECT status, phase, abandoned_reason FROM matches WHERE id = ?')
						.get(game.matchId)
				).toEqual({ status: 'abandoned', phase: 'abandoned', abandoned_reason: 'persistence' });
			});
		} finally {
			temp.dispose();
		}
	});

	it('keeps scribble strokes private after restart restore of an abandoned match', () => {
		const temp = createTempDatabase();
		try {
			const game = createGame(temp.repository, { scribbleMs: 50000 });
			game.engine.tick(T0 + 100);
			game.engine.handle(
				game.roleAId,
				{ type: 'stroke_start', strokeId: 'sec1' as never, x: 0.3, y: 0.3 },
				T0 + 150
			);
			game.engine.handle(
				game.roleAId,
				{ type: 'stroke_end', strokeId: 'sec1' as never },
				T0 + 180
			);
			game.engine.disconnect(game.roleAId, T0 + 200);
			game.engine.tick(T0 + 200 + 500);

			temp.reopen();
			const restarted = createRestartedEngine(temp.repository);
			const finisher = restarted.connect(game.tokens.get(game.roleBId)!, T0 + 1000);
			expect(finisher.snapshot.match!.phase).toBe('abandoned');
			expect(finisher.snapshot.match!.strokes).toEqual([]);
			const scribbler = restarted.connect(game.tokens.get(game.roleAId)!, T0 + 1100);
			expect(scribbler.snapshot.match!.strokes.map((stroke) => stroke.id)).toEqual(['sec1']);
		} finally {
			temp.dispose();
		}
	});
});
