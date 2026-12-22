import { describe, expect, it } from 'vitest';
import {
	MAX_BATCH_POINTS,
	MAX_POINTS_PER_ROUND,
	MAX_POINTS_PER_STROKE,
	MAX_STROKES_PER_ROUND,
	PROTOCOL_VERSION,
	parseClientMessage,
	parseServerMessage,
	type PlayerId,
	type ReconnectToken,
	type Snapshot,
	type StrokeId
} from '../src/lib/protocol';
import { classifyPersistedMatch, GameEngine, type Effect, type EngineOptions } from './engine';
import type { GameRepository, PersistedMatchState } from './repository';

const T0 = 1_000_000;
const DEFAULT_CATEGORIES = ['animal', 'food', 'vehicle', 'object', 'place', 'nature'];

function makeEngine(options: EngineOptions = {}): GameEngine {
	let idCounter = 0;
	let tokenCounter = 0;
	return new GameEngine({
		rng: () => 0,
		newId: () => `id_${++idCounter}`,
		newToken: () => `tok_${++tokenCounter}`,
		...options
	});
}

function expectValidMessages(effects: Effect[]): void {
	for (const effect of effects) {
		expect(parseServerMessage(JSON.stringify(effect.message)).ok).toBe(true);
	}
}

function snapshotsFor(effects: Effect[], playerId: PlayerId): Snapshot[] {
	const snapshots: Snapshot[] = [];
	for (const effect of effects) {
		if (effect.target === playerId && effect.message.type === 'snapshot') {
			snapshots.push(effect.message.snapshot);
		}
	}
	return snapshots;
}

function lastSnapshotFor(effects: Effect[], playerId: PlayerId): Snapshot {
	const snapshots = snapshotsFor(effects, playerId);
	const last = snapshots[snapshots.length - 1];
	if (!last) throw new Error(`No snapshot effect for ${playerId}`);
	return last;
}

function errorCodesFor(effects: Effect[], playerId: PlayerId): string[] {
	const codes: string[] = [];
	for (const effect of effects) {
		if (effect.target === playerId && effect.message.type === 'error') {
			codes.push(effect.message.code);
		}
	}
	return codes;
}

function setupPair(options: EngineOptions = {}) {
	const engine = makeEngine(options);
	const a = engine.connect(undefined, T0);
	const b = engine.connect(undefined, T0);
	const welcome = {
		type: 'welcome',
		protocol: PROTOCOL_VERSION,
		token: a.token,
		snapshot: a.snapshot
	};
	expect(parseServerMessage(JSON.stringify(welcome)).ok).toBe(true);

	const queueA = engine.handle(a.playerId, { type: 'queue_join' }, T0);
	const queueB = engine.handle(b.playerId, { type: 'queue_join' }, T0);
	expectValidMessages(queueA);
	expectValidMessages(queueB);

	const snapA = lastSnapshotFor(queueB, a.playerId);
	const snapB = lastSnapshotFor(queueB, b.playerId);
	const tokens = new Map<PlayerId, ReconnectToken>([
		[a.playerId, a.token],
		[b.playerId, b.token]
	]);
	const roleAId = snapA.match!.self.roundRole === 'A' ? a.playerId : b.playerId;
	const roleBId = roleAId === a.playerId ? b.playerId : a.playerId;
	return { engine, a, b, tokens, snapA, snapB, roleAId, roleBId, queueA, queueB };
}

function pointsArray(count: number, x = 0.5, y = 0.5) {
	return Array.from({ length: count }, () => ({ x, y }));
}

class CountingRepository implements GameRepository {
	createStrokeCalls = 0;
	appendCalls = 0;
	endCalls = 0;
	appendPayloadPoints: number[] = [];
	createStroke(..._args: Parameters<GameRepository['createStroke']>): void {
		this.createStrokeCalls++;
	}
	appendStrokePoints(...args: Parameters<GameRepository['appendStrokePoints']>): void {
		this.appendCalls++;
		this.appendPayloadPoints.push(args[2].length);
	}
	endStroke(..._args: Parameters<GameRepository['endStroke']>): void {
		this.endCalls++;
	}
	createMatch(..._args: Parameters<GameRepository['createMatch']>): void {}
	saveMatch(..._args: Parameters<GameRepository['saveMatch']>): void {}
	saveLabel(..._args: Parameters<GameRepository['saveLabel']>): void {}
	saveBet(..._args: Parameters<GameRepository['saveBet']>): void {}
	resolveRound(..._args: Parameters<GameRepository['resolveRound']>): void {}
	listActiveMatchIds(
		..._args: Parameters<GameRepository['listActiveMatchIds']>
	): ReturnType<GameRepository['listActiveMatchIds']> {
		return [];
	}
	findLatestMatchIdByTokenHash(
		..._args: Parameters<GameRepository['findLatestMatchIdByTokenHash']>
	): null {
		return null;
	}
	loadMatchState(..._args: Parameters<GameRepository['loadMatchState']>): never {
		throw new Error('No persisted match');
	}
	loadMatchIdentity(..._args: Parameters<GameRepository['loadMatchIdentity']>): null {
		return null;
	}
	abandonMatchById(..._args: Parameters<GameRepository['abandonMatchById']>): void {}
	close(): void {}
}

function makePersistedState(
	overrides: {
		status?: PersistedMatchState['match']['status'];
		phase?: PersistedMatchState['match']['phase'];
		deadline?: number | null;
		roles?: [string, string];
	} = {}
): PersistedMatchState {
	return {
		match: {
			id: 'm1' as never,
			status: overrides.status ?? 'active',
			phase: overrides.phase ?? 'round1_scribble',
			round: 1,
			round1Category: 'animal',
			round2Category: 'food',
			phaseStartedAt: T0,
			phaseDeadline: overrides.deadline === undefined ? T0 + 1000 : overrides.deadline,
			createdAt: T0,
			updatedAt: T0,
			completedAt: null,
			abandonedAt: null,
			abandonedReason: null,
			round1ScribblerId: 'p1' as never,
			round1ScribbleRevealed: false,
			round2ScribbleRevealed: false
		},
		participants: [
			{ playerId: 'p1' as never, alias: 'A1', role: (overrides.roles?.[0] ?? 'A') as never, tokenHash: 'h1' },
			{ playerId: 'p2' as never, alias: 'A2', role: (overrides.roles?.[1] ?? 'B') as never, tokenHash: 'h2' }
		] as PersistedMatchState['participants'],
		strokes: [],
		rounds: [
			{ round: 1, category: 'animal', label: null, bet: null, resolution: null },
			{ round: 2, category: 'food', label: null, bet: null, resolution: null }
		] as PersistedMatchState['rounds'],
		clipId: null
	};
}

describe('classifyPersistedMatch', () => {
	it('restores a valid active match before its deadline', () => {
		expect(classifyPersistedMatch(makePersistedState(), T0 + 500)).toBe('restore');
	});

	it('abandons disconnect when the deadline has passed', () => {
		expect(classifyPersistedMatch(makePersistedState(), T0 + 1500)).toBe('abandon-disconnect');
	});

	it('abandons persistence for a null deadline active match', () => {
		expect(classifyPersistedMatch(makePersistedState({ deadline: null }), T0)).toBe(
			'abandon-persistence'
		);
	});

	it('abandons persistence for same-role participants', () => {
		expect(classifyPersistedMatch(makePersistedState({ roles: ['A', 'A'] }), T0)).toBe(
			'abandon-persistence'
		);
	});

	it('abandons persistence for an unknown phase', () => {
		expect(classifyPersistedMatch(makePersistedState({ phase: 'bogus_phase' as never }), T0)).toBe(
			'abandon-persistence'
		);
	});

	it('passes terminal matches through untouched past any deadline', () => {
		expect(
			classifyPersistedMatch(makePersistedState({ status: 'complete', phase: 'complete' }), T0 + 9999)
		).toBe('restore');
		expect(
			classifyPersistedMatch(
				makePersistedState({ status: 'abandoned', phase: 'abandoned' }),
				T0 + 9999
			)
		).toBe('restore');
	});

	it('abandons persistence for status and phase mismatches', () => {
		const mismatches: Array<
			[PersistedMatchState['match']['status'], PersistedMatchState['match']['phase'], number | null]
		> = [
			['complete', 'round1_draw', T0 - 15000],
			['complete', 'round1_draw', null],
			['complete', 'abandoned', null],
			['abandoned', 'round1_draw', T0 + 1000],
			['abandoned', 'complete', null],
			['active', 'complete', null],
			['active', 'abandoned', T0 + 1000]
		];
		for (const [status, phase, deadline] of mismatches) {
			expect(
				classifyPersistedMatch(makePersistedState({ status, phase, deadline }), T0)
			).toBe('abandon-persistence');
		}
	});
});

describe('GameEngine pairing and queue', () => {
	it('pairs two queued players with distinct aliases and opposite roles; a third waits', () => {
		const engine = makeEngine();
		const first = engine.connect(undefined, T0);
		const second = engine.connect(undefined, T0);
		expect(first.playerId).not.toBe(second.playerId);
		expect(first.token).not.toBe(second.token);
		expect(first.snapshot.self).toMatchObject({
			playerId: first.playerId,
			alias: null,
			queued: false,
			queueSize: null
		});
		expect(first.snapshot.match).toBeNull();

		const soloEffects = engine.handle(first.playerId, { type: 'queue_join' }, T0);
		expectValidMessages(soloEffects);
		expect(soloEffects).toHaveLength(1);
		const soloSnapshot = lastSnapshotFor(soloEffects, first.playerId);
		expect(soloSnapshot.self).toMatchObject({
			playerId: first.playerId,
			alias: null,
			queued: true,
			queueSize: 1
		});
		expect(soloSnapshot.match).toBeNull();
		expect(engine.nextDeadline()).toBeNull();

		expect(engine.handle(first.playerId, { type: 'queue_join' }, T0)).toEqual([]);

		const pairEffects = engine.handle(second.playerId, { type: 'queue_join' }, T0);
		expectValidMessages(pairEffects);
		expect(pairEffects).toHaveLength(2);
		const firstSnap = lastSnapshotFor(pairEffects, first.playerId);
		const secondSnap = lastSnapshotFor(pairEffects, second.playerId);

		expect(firstSnap.match).not.toBeNull();
		expect(secondSnap.match).not.toBeNull();
		expect(firstSnap.match!.id).toBe(secondSnap.match!.id);
		expect(firstSnap.match).toMatchObject({
			phase: 'matched',
			round: 1,
			phaseStartedAt: T0,
			phaseDeadline: T0 + 3000,
			abandonedReason: null,
			strokes: []
		});
		expect(DEFAULT_CATEGORIES).toContain(firstSnap.match!.category);
		expect(secondSnap.match!.category).toBe(firstSnap.match!.category);

		expect(firstSnap.match!.self.alias.length).toBeGreaterThan(0);
		expect(secondSnap.match!.self.alias.length).toBeGreaterThan(0);
		expect(firstSnap.match!.self.alias).not.toBe(secondSnap.match!.self.alias);
		expect(firstSnap.match!.self.alias).toBe(secondSnap.match!.opponent.alias);
		expect(secondSnap.match!.self.alias).toBe(firstSnap.match!.opponent.alias);

		expect(firstSnap.match!.self.roundRole).not.toBe(firstSnap.match!.opponent.roundRole);
		expect(firstSnap.match!.self.roundRole).not.toBe(secondSnap.match!.self.roundRole);
		expect(firstSnap.match!.self.canDraw).toBe(false);
		expect(secondSnap.match!.self.canDraw).toBe(false);
		expect(firstSnap.match!.opponent.online).toBe(true);
		expect(secondSnap.match!.opponent.online).toBe(true);
		expect(firstSnap.self).toMatchObject({
			playerId: first.playerId,
			alias: firstSnap.match!.self.alias,
			queued: false,
			queueSize: null
		});
		expect(firstSnap.serverNow).toBe(T0);
		expect(firstSnap.revision).toBeGreaterThan(soloSnapshot.revision);
		expect(engine.nextDeadline()).toBe(T0 + 3000);

		const third = engine.connect(undefined, T0);
		const thirdQueue = engine.handle(third.playerId, { type: 'queue_join' }, T0);
		expectValidMessages(thirdQueue);
		expect(thirdQueue).toHaveLength(1);
		expect(thirdQueue[0]!.target).toBe(third.playerId);
		const thirdSnap = lastSnapshotFor(thirdQueue, third.playerId);
		expect(thirdSnap.match).toBeNull();
		expect(thirdSnap.self).toMatchObject({
			playerId: third.playerId,
			alias: null,
			queued: true,
			queueSize: 1
		});

		const leave = engine.handle(third.playerId, { type: 'queue_leave' }, T0);
		expectValidMessages(leave);
		expect(leave).toHaveLength(1);
		const leftSnap = lastSnapshotFor(leave, third.playerId);
		expect(leftSnap.self).toMatchObject({
			playerId: third.playerId,
			alias: null,
			queued: false,
			queueSize: null
		});
		expect(leftSnap.match).toBeNull();

		const leaveAgain = engine.handle(third.playerId, { type: 'queue_leave' }, T0);
		expect(errorCodesFor(leaveAgain, third.playerId)).toEqual(['not_queued']);
		expect(engine.connect(third.token, T0).snapshot.revision).toBe(leftSnap.revision);

		const inMatchJoin = engine.handle(first.playerId, { type: 'queue_join' }, T0 + 10);
		expect(errorCodesFor(inMatchJoin, first.playerId)).toEqual(['already_in_match']);
		const inMatchLeave = engine.handle(first.playerId, { type: 'queue_leave' }, T0 + 10);
		expect(errorCodesFor(inMatchLeave, first.playerId)).toEqual(['not_queued']);
	});

	it('removes a queued player immediately on disconnect', () => {
		const engine = makeEngine();
		const waiting = engine.connect(undefined, T0);
		const newcomer = engine.connect(undefined, T0);
		engine.handle(waiting.playerId, { type: 'queue_join' }, T0);

		expect(engine.disconnect(waiting.playerId, T0 + 10)).toEqual([]);

		const joined = engine.handle(newcomer.playerId, { type: 'queue_join' }, T0 + 20);
		expectValidMessages(joined);
		expect(joined).toHaveLength(1);
		const snap = lastSnapshotFor(joined, newcomer.playerId);
		expect(snap.match).toBeNull();
		expect(snap.self).toMatchObject({ queued: true, queueSize: 1 });
		expect(engine.nextDeadline()).toBeNull();
	});

	it('uses configured timings and distinct round categories', () => {
		const engine = makeEngine({
			readyMs: 100,
			scribbleMs: 200,
			drawMs: 300,
			revealMs: 400,
			reconnectGraceMs: 500,
			categories: ['alpha', 'beta']
		});
		const a = engine.connect(undefined, 0);
		const b = engine.connect(undefined, 0);
		engine.handle(a.playerId, { type: 'queue_join' }, 0);
		const paired = engine.handle(b.playerId, { type: 'queue_join' }, 0);
		expectValidMessages(paired);
		const matched = lastSnapshotFor(paired, a.playerId);
		expect(matched.match!.category).toBe('alpha');
		expect(matched.match!.phaseDeadline).toBe(100);

		const scribble = lastSnapshotFor(engine.tick(100), a.playerId);
		expect(scribble.match!).toMatchObject({
			phase: 'round1_scribble',
			phaseStartedAt: 100,
			phaseDeadline: 300
		});
		const draw = lastSnapshotFor(engine.tick(300), a.playerId);
		expect(draw.match!).toMatchObject({
			phase: 'round1_draw',
			phaseStartedAt: 300,
			phaseDeadline: 600
		});
		const reveal = lastSnapshotFor(engine.tick(600), a.playerId);
		expect(reveal.match!).toMatchObject({
			phase: 'round1_reveal',
			phaseStartedAt: 600,
			phaseDeadline: 1000
		});
		const round2 = lastSnapshotFor(engine.tick(1000), a.playerId);
		expect(round2.match!).toMatchObject({
			phase: 'round2_scribble',
			round: 2,
			category: 'beta',
			phaseStartedAt: 1000,
			phaseDeadline: 1200
		});
	});
});

describe('GameEngine phase progression', () => {
	it('advances exact deadlines through both rounds, swaps roles, and remains terminal at complete', () => {
		const { engine, a, b, snapA, snapB } = setupPair();
		const round1Category = snapA.match!.category!;
		const round1RoleA = snapA.match!.self.roundRole;
		const round1RoleB = snapB.match!.self.roundRole;
		expect(engine.nextDeadline()).toBe(T0 + 3000);
		expect(engine.tick(T0 + 2999)).toEqual([]);

		const toScribble = engine.tick(T0 + 3000);
		expectValidMessages(toScribble);
		const scribbleA = lastSnapshotFor(toScribble, a.playerId);
		const scribbleB = lastSnapshotFor(toScribble, b.playerId);
		expect(scribbleA.match!).toMatchObject({
			phase: 'round1_scribble',
			round: 1,
			category: round1Category,
			phaseStartedAt: T0 + 3000,
			phaseDeadline: T0 + 18000
		});
		expect(scribbleB.match!.phase).toBe('round1_scribble');
		expect(scribbleA.match!.self.canDraw).toBe(scribbleA.match!.self.roundRole === 'A');
		expect(scribbleB.match!.self.canDraw).toBe(scribbleB.match!.self.roundRole === 'A');
		expect(engine.nextDeadline()).toBe(T0 + 18000);

		const lateNow = T0 + 18000 + 5000;
		const toDraw = engine.tick(lateNow);
		expectValidMessages(toDraw);
		const drawA = lastSnapshotFor(toDraw, a.playerId);
		const drawB = lastSnapshotFor(toDraw, b.playerId);
		expect(drawA.match!).toMatchObject({
			phase: 'round1_draw',
			round: 1,
			phaseStartedAt: T0 + 18000,
			phaseDeadline: T0 + 63000
		});
		expect(drawA.match!.phaseDeadline).not.toBe(lateNow + 45000);
		expect(drawA.match!.self.canDraw).toBe(drawA.match!.self.roundRole === 'B');
		expect(drawB.match!.self.canDraw).toBe(drawB.match!.self.roundRole === 'B');
		expect(engine.nextDeadline()).toBe(T0 + 63000);

		const toReveal1 = engine.tick(T0 + 63000);
		expectValidMessages(toReveal1);
		const reveal1 = lastSnapshotFor(toReveal1, a.playerId);
		expect(reveal1.match!).toMatchObject({
			phase: 'round1_reveal',
			round: 1,
			phaseStartedAt: T0 + 63000,
			phaseDeadline: T0 + 73000
		});
		expect(reveal1.match!.self.canDraw).toBe(false);

		const toScribble2 = engine.tick(T0 + 73000);
		expectValidMessages(toScribble2);
		const scribble2A = lastSnapshotFor(toScribble2, a.playerId);
		const scribble2B = lastSnapshotFor(toScribble2, b.playerId);
		expect(scribble2A.match!).toMatchObject({
			phase: 'round2_scribble',
			round: 2,
			phaseStartedAt: T0 + 73000,
			phaseDeadline: T0 + 88000
		});
		expect(scribble2A.match!.category).not.toBe(round1Category);
		expect(DEFAULT_CATEGORIES).toContain(scribble2A.match!.category);
		const expectedA2 = round1RoleA === 'A' ? 'B' : 'A';
		const expectedB2 = round1RoleB === 'A' ? 'B' : 'A';
		expect(scribble2A.match!.self.roundRole).toBe(expectedA2);
		expect(scribble2B.match!.self.roundRole).toBe(expectedB2);
		expect(scribble2A.match!.self.canDraw).toBe(expectedA2 === 'A');
		expect(scribble2B.match!.self.canDraw).toBe(expectedB2 === 'A');
		expect(scribble2A.match!.strokes).toEqual([]);

		const toDraw2 = engine.tick(T0 + 88000);
		expectValidMessages(toDraw2);
		const draw2A = lastSnapshotFor(toDraw2, a.playerId);
		expect(draw2A.match!).toMatchObject({
			phase: 'round2_draw',
			round: 2,
			phaseStartedAt: T0 + 88000,
			phaseDeadline: T0 + 133000
		});
		expect(draw2A.match!.self.canDraw).toBe(draw2A.match!.self.roundRole === 'B');

		const toReveal2 = engine.tick(T0 + 133000);
		expectValidMessages(toReveal2);
		const reveal2 = lastSnapshotFor(toReveal2, a.playerId);
		expect(reveal2.match!).toMatchObject({
			phase: 'round2_reveal',
			round: 2,
			phaseStartedAt: T0 + 133000,
			phaseDeadline: T0 + 143000
		});
		expect(reveal2.match!.self.canDraw).toBe(false);

		const toComplete = engine.tick(T0 + 143000);
		expectValidMessages(toComplete);
		const completeA = lastSnapshotFor(toComplete, a.playerId);
		const completeB = lastSnapshotFor(toComplete, b.playerId);
		expect(completeA.match!).toMatchObject({
			phase: 'complete',
			round: 2,
			category: scribble2A.match!.category,
			phaseStartedAt: T0 + 143000,
			phaseDeadline: null,
			abandonedReason: null,
			strokes: []
		});
		expect(completeA.match!.self.canDraw).toBe(false);
		expect(completeA.match!.self.roundRole).toBe(expectedA2);
		expect(completeA.match!.opponent.online).toBe(true);
		expect(completeB.match!.phase).toBe('complete');
		expect(completeA.match!.self.alias.length).toBeGreaterThan(0);
		expect(completeA.match!.id).toBe(snapA.match!.id);
		expect(engine.nextDeadline()).toBeNull();
		expect(engine.tick(T0 + 300000)).toEqual([]);

		const reconnect = engine.connect(a.token, T0 + 300000);
		expectValidMessages(reconnect.effects);
		expect(reconnect.snapshot.match!.phase).toBe('complete');
		expect(reconnect.snapshot.match!.id).toBe(snapA.match!.id);

		const oldMatchId = snapA.match!.id;
		const requeueA = engine.handle(a.playerId, { type: 'queue_join' }, T0 + 300000);
		expectValidMessages(requeueA);
		const queuedA = lastSnapshotFor(requeueA, a.playerId);
		expect(queuedA.match).toBeNull();
		expect(queuedA.self).toMatchObject({ queued: true, alias: null, queueSize: 1 });
		const requeueB = engine.handle(b.playerId, { type: 'queue_join' }, T0 + 300000);
		expectValidMessages(requeueB);
		const freshA = lastSnapshotFor(requeueB, a.playerId);
		const freshB = lastSnapshotFor(requeueB, b.playerId);
		expect(freshA.match).not.toBeNull();
		expect(freshA.match!.id).not.toBe(oldMatchId);
		expect(freshA.match!.id).toBe(freshB.match!.id);
		expect(freshA.match!).toMatchObject({
			phase: 'matched',
			round: 1,
			phaseStartedAt: T0 + 300000,
			phaseDeadline: T0 + 303000
		});
	});
});

describe('GameEngine scribble privacy and strokes', () => {
	it('keeps scribble strokes private to the drawer and reveals them when draw starts', () => {
		const { engine, tokens, snapA, roleAId, roleBId } = setupPair();
		const toScribble = engine.tick(T0 + 3000);
		expectValidMessages(toScribble);
		expect(lastSnapshotFor(toScribble, roleAId).match!.self.canDraw).toBe(true);
		expect(lastSnapshotFor(toScribble, roleBId).match!.self.canDraw).toBe(false);

		const startAt = T0 + 3000 + 1000;
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.123456, y: 0.987654 },
				startAt
			)
		).toEqual([]);
		expect(
			engine.handle(
				roleAId,
				{
					type: 'stroke_points',
					strokeId: 's1' as StrokeId,
					points: [{ x: 0.23456, y: 0.34567 }]
				},
				startAt + 250
			)
		).toEqual([]);
		expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as StrokeId }, startAt + 500)).toEqual(
			[]
		);

		const activeAt = T0 + 3000 + 2000;
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 's2' as StrokeId, x: 0.5, y: 0.5 },
				activeAt
			)
		).toEqual([]);
		expect(
			engine.handle(
				roleAId,
				{
					type: 'stroke_points',
					strokeId: 's2' as StrokeId,
					points: [{ x: 0.6, y: 0.6 }]
				},
				activeAt + 100
			)
		).toEqual([]);

		const finisherNow = engine.connect(tokens.get(roleBId)!, activeAt + 200);
		expectValidMessages(finisherNow.effects);
		expect(finisherNow.snapshot.match!.phase).toBe('round1_scribble');
		expect(finisherNow.snapshot.match!.strokes).toEqual([]);

		const drawerNow = engine.connect(tokens.get(roleAId)!, activeAt + 200);
		expectValidMessages(drawerNow.effects);
		expect(drawerNow.snapshot.match!.strokes).toEqual([
			{
				id: 's1',
				round: 1,
				kind: 'scribble',
				points: [
					{ x: 0.1235, y: 0.9877, t: 1000 },
					{ x: 0.2346, y: 0.3457, t: 1250 }
				]
			},
			{
				id: 's2',
				round: 1,
				kind: 'scribble',
				points: [
					{ x: 0.5, y: 0.5, t: 2000 },
					{ x: 0.6, y: 0.6, t: 2100 }
				]
			}
		]);

		const toDraw = engine.tick(T0 + 18000);
		expectValidMessages(toDraw);
		const drawFinisher = lastSnapshotFor(toDraw, roleBId);
		const drawScribbler = lastSnapshotFor(toDraw, roleAId);
		expect(drawFinisher.match!.phase).toBe('round1_draw');
		expect(drawFinisher.match!.self.canDraw).toBe(true);
		expect(drawScribbler.match!.self.canDraw).toBe(false);
		for (const snapshot of [drawFinisher, drawScribbler]) {
			expect(snapshot.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 's2']);
			expect(snapshot.match!.strokes[0]!.points).toEqual([
				{ x: 0.1235, y: 0.9877, t: 1000 },
				{ x: 0.2346, y: 0.3457, t: 1250 }
			]);
			expect(snapshot.match!.strokes[1]!.points).toEqual([
				{ x: 0.5, y: 0.5, t: 2000 },
				{ x: 0.6, y: 0.6, t: 2100 }
			]);
		}
		expect(snapA.match!.id).toBe(drawFinisher.match!.id);
	});

	it('streams finisher strokes live only to the scribbler during draw', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair();
		engine.tick(T0 + 3000);
		const drawStart = T0 + 18000;
		const toDraw = engine.tick(drawStart);
		expectValidMessages(toDraw);
		expect(lastSnapshotFor(toDraw, roleBId).match!.self.canDraw).toBe(true);

		const startEffects = engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f1' as StrokeId, x: 0.111111, y: 0.222222 },
			drawStart + 500
		);
		expectValidMessages(startEffects);
		expect(startEffects).toEqual([
			{
				target: roleAId,
				message: {
					type: 'stroke',
					event: {
						kind: 'start',
						strokeId: 'f1',
						round: 1,
						drawKind: 'finish',
						point: { x: 0.1111, y: 0.2222, t: 500 }
					}
				}
			}
		]);

		const appendEffects = engine.handle(
			roleBId,
			{
				type: 'stroke_points',
				strokeId: 'f1' as StrokeId,
				points: [
					{ x: 0.33333, y: 0.44444 },
					{ x: 0.55555, y: 0.66666 }
				]
			},
			drawStart + 700
		);
		expectValidMessages(appendEffects);
		expect(appendEffects).toEqual([
			{
				target: roleAId,
				message: {
					type: 'stroke',
					event: {
						kind: 'append',
						strokeId: 'f1',
						points: [
							{ x: 0.3333, y: 0.4444, t: 700 },
							{ x: 0.5556, y: 0.6667, t: 700 }
						]
					}
				}
			}
		]);

		const endEffects = engine.handle(
			roleBId,
			{ type: 'stroke_end', strokeId: 'f1' as StrokeId },
			drawStart + 900
		);
		expectValidMessages(endEffects);
		expect(endEffects).toEqual([
			{
				target: roleAId,
				message: { type: 'stroke', event: { kind: 'end', strokeId: 'f1' } }
			}
		]);

		const scribblerView = engine.connect(tokens.get(roleAId)!, drawStart + 1000);
		expect(scribblerView.snapshot.match!.strokes).toEqual([
			{
				id: 'f1',
				round: 1,
				kind: 'finish',
				points: [
					{ x: 0.1111, y: 0.2222, t: 500 },
					{ x: 0.3333, y: 0.4444, t: 700 },
					{ x: 0.5556, y: 0.6667, t: 700 }
				]
			}
		]);
		const drawerView = engine.connect(tokens.get(roleBId)!, drawStart + 1000);
		expect(drawerView.snapshot.match!.strokes).toEqual(
			scribblerView.snapshot.match!.strokes
		);
	});

	it('rejects wrong role, wrong phase, duplicate active, reused ids, and unknown active ids', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair();
		const matchedError = engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 's0' as StrokeId, x: 0.1, y: 0.1 },
			T0 + 10
		);
		expectValidMessages(matchedError);
		expect(errorCodesFor(matchedError, roleAId)).toEqual(['not_drawing']);
		const revisionAtMatched = engine.connect(tokens.get(roleAId)!, T0 + 20).snapshot.revision;

		engine.tick(T0 + 3000);
		const revisionAtScribble = engine.connect(tokens.get(roleAId)!, T0 + 3100).snapshot.revision;
		const wrongRole = engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 's0' as StrokeId, x: 0.1, y: 0.1 },
			T0 + 3100
		);
		expectValidMessages(wrongRole);
		expect(errorCodesFor(wrongRole, roleBId)).toEqual(['not_drawing']);
		expect(engine.connect(tokens.get(roleAId)!, T0 + 3100).snapshot.revision).toBe(revisionAtScribble);

		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.1, y: 0.1 },
				T0 + 3200
			)
		).toEqual([]);
		const revisionAfterStart = engine.connect(tokens.get(roleAId)!, T0 + 3200).snapshot.revision;
		expect(revisionAfterStart).toBeGreaterThan(revisionAtMatched);

		const duplicateActive = engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 's2' as StrokeId, x: 0.2, y: 0.2 },
			T0 + 3300
		);
		expectValidMessages(duplicateActive);
		expect(errorCodesFor(duplicateActive, roleAId)).toEqual(['stroke_in_progress']);

		const unknownPoints = engine.handle(
			roleAId,
			{ type: 'stroke_points', strokeId: 'other' as StrokeId, points: [{ x: 0.2, y: 0.2 }] },
			T0 + 3400
		);
		expect(errorCodesFor(unknownPoints, roleAId)).toEqual(['unknown_stroke']);

		const unknownEnd = engine.handle(
			roleAId,
			{ type: 'stroke_end', strokeId: 'other' as StrokeId },
			T0 + 3400
		);
		expect(errorCodesFor(unknownEnd, roleAId)).toEqual(['unknown_stroke']);

		expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as StrokeId }, T0 + 3500)).toEqual(
			[]
		);
		const revisionAfterEnd = engine.connect(tokens.get(roleAId)!, T0 + 3500).snapshot.revision;
		expect(revisionAfterEnd).toBeGreaterThan(revisionAfterStart);

		const reusedId = engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.1, y: 0.1 },
			T0 + 3600
		);
		expectValidMessages(reusedId);
		expect(errorCodesFor(reusedId, roleAId)).toEqual(['bad_message']);

		const inactivePoints = engine.handle(
			roleAId,
			{ type: 'stroke_points', strokeId: 's1' as StrokeId, points: [{ x: 0.2, y: 0.2 }] },
			T0 + 3700
		);
		expect(errorCodesFor(inactivePoints, roleAId)).toEqual(['unknown_stroke']);
		const inactiveEnd = engine.handle(
			roleAId,
			{ type: 'stroke_end', strokeId: 's1' as StrokeId },
			T0 + 3700
		);
		expect(errorCodesFor(inactiveEnd, roleAId)).toEqual(['unknown_stroke']);

		const revisionAfterErrors = engine.connect(tokens.get(roleAId)!, T0 + 3800).snapshot.revision;
		expect(revisionAfterErrors).toBe(revisionAfterEnd);

		engine.tick(T0 + 18000);
		const wrongRoleDraw = engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 'f0' as StrokeId, x: 0.1, y: 0.1 },
			T0 + 18100
		);
		expect(errorCodesFor(wrongRoleDraw, roleAId)).toEqual(['not_drawing']);
		expect(
			engine.handle(
				roleBId,
				{ type: 'stroke_start', strokeId: 'f1' as StrokeId, x: 0.1, y: 0.1 },
				T0 + 18200
			)
		).toEqual([
			{
				target: roleAId,
				message: {
					type: 'stroke',
					event: {
						kind: 'start',
						strokeId: 'f1',
						round: 1,
						drawKind: 'finish',
						point: { x: 0.1, y: 0.1, t: 200 }
					}
				}
			}
		]);

		engine.tick(T0 + 63000);
		const revealStart = engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f2' as StrokeId, x: 0.1, y: 0.1 },
			T0 + 63100
		);
		expectValidMessages(revealStart);
		expect(errorCodesFor(revealStart, roleBId)).toEqual(['not_drawing']);
	});

	it('rejects a round-1 stroke id reused in round 2 without abandoning the match', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair();
		engine.tick(T0 + 3000);
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'shared' as StrokeId, x: 0.1, y: 0.1 },
				T0 + 3200
			)
		).toEqual([]);
		expect(
			engine.handle(roleAId, { type: 'stroke_end', strokeId: 'shared' as StrokeId }, T0 + 3300)
		).toEqual([]);

		// Round 1 reveal ends at T0+73000, when round 2 scribble starts.
		engine.tick(T0 + 73000);
		const round2 = engine.connect(tokens.get(roleAId)!, T0 + 73100).snapshot;
		expect(round2.match!.phase).toBe('round2_scribble');
		const round2Scribbler = round2.match!.self.canDraw ? roleAId : roleBId;

		const reused = engine.handle(
			round2Scribbler,
			{ type: 'stroke_start', strokeId: 'shared' as StrokeId, x: 0.2, y: 0.2 },
			T0 + 73200
		);
		expectValidMessages(reused);
		expect(errorCodesFor(reused, round2Scribbler)).toEqual(['bad_message']);
		expect(snapshotsFor(reused, round2Scribbler)).toEqual([]);
		expect(snapshotsFor(reused, round2Scribbler === roleAId ? roleBId : roleAId)).toEqual([]);

		const after = engine.connect(tokens.get(round2Scribbler)!, T0 + 73300).snapshot;
		expect(after.match!.phase).toBe('round2_scribble');
		expect(after.match!.strokes).toEqual([]);

		expect(
			engine.handle(
				round2Scribbler,
				{ type: 'stroke_start', strokeId: 'fresh' as StrokeId, x: 0.2, y: 0.2 },
				T0 + 73400
			)
		).toEqual([]);
		expect(
			engine.handle(
				round2Scribbler,
				{ type: 'stroke_end', strokeId: 'fresh' as StrokeId },
				T0 + 73500
			)
		).toEqual([]);
	});

	it('enforces batch and per-stroke caps with no partial appends', () => {
		const { engine, tokens, roleAId } = setupPair();
		engine.tick(T0 + 3000);
		const now = T0 + 4000;

		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'batch' as StrokeId, x: 0.5, y: 0.5 },
				now
			)
		).toEqual([]);
		const overBatch = engine.handle(
			roleAId,
			{
				type: 'stroke_points',
				strokeId: 'batch' as StrokeId,
				points: pointsArray(MAX_BATCH_POINTS + 1)
			},
			now
		);
		expectValidMessages(overBatch);
		expect(errorCodesFor(overBatch, roleAId)).toEqual(['limit_exceeded']);
		expect(
			engine.handle(
				roleAId,
				{
					type: 'stroke_points',
					strokeId: 'batch' as StrokeId,
					points: pointsArray(MAX_BATCH_POINTS)
				},
				now
			)
		).toEqual([]);
		const afterBatch = engine.connect(tokens.get(roleAId)!, now).snapshot.match!.strokes[0]!;
		expect(afterBatch.points).toHaveLength(1 + MAX_BATCH_POINTS);
		expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 'batch' as StrokeId }, now)).toEqual(
			[]
		);

		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'long' as StrokeId, x: 0.5, y: 0.5 },
				now
			)
		).toEqual([]);
		const fullBatch = pointsArray(MAX_BATCH_POINTS);
		const fullBatches = Math.floor((MAX_POINTS_PER_STROKE - 1) / MAX_BATCH_POINTS);
		for (let i = 0; i < fullBatches; i++) {
			engine.handle(
				roleAId,
				{ type: 'stroke_points', strokeId: 'long' as StrokeId, points: fullBatch },
				now
			);
		}
		const remainingPoints = MAX_POINTS_PER_STROKE - 1 - fullBatches * MAX_BATCH_POINTS;
		expect(
			engine.handle(
				roleAId,
				{
					type: 'stroke_points',
					strokeId: 'long' as StrokeId,
					points: pointsArray(remainingPoints)
				},
				now
			)
		).toEqual([]);

		const overStroke = engine.handle(
			roleAId,
			{ type: 'stroke_points', strokeId: 'long' as StrokeId, points: [{ x: 0.5, y: 0.5 }] },
			now
		);
		expect(errorCodesFor(overStroke, roleAId)).toEqual(['limit_exceeded']);
		const longStroke = engine
			.connect(tokens.get(roleAId)!, now)
			.snapshot.match!.strokes.find((stroke) => stroke.id === 'long')!;
		expect(longStroke.points).toHaveLength(MAX_POINTS_PER_STROKE);
		expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 'long' as StrokeId }, now)).toEqual(
			[]
		);
	});

	it('enforces the per-round point and stroke caps including active strokes', () => {
		const batch64 = pointsArray(MAX_BATCH_POINTS);
		const now = T0 + 4000;

		const fresh = setupPair();
		fresh.engine.tick(T0 + 3000);
		for (let strokeIndex = 0; strokeIndex < 7; strokeIndex++) {
			const id = `s${strokeIndex}` as StrokeId;
			fresh.engine.handle(
				fresh.roleAId,
				{ type: 'stroke_start', strokeId: id, x: 0.5, y: 0.5 },
				now
			);
			for (let batchIndex = 0; batchIndex < 31; batchIndex++) {
				fresh.engine.handle(
					fresh.roleAId,
					{ type: 'stroke_points', strokeId: id, points: batch64 },
					now
				);
			}
			fresh.engine.handle(
				fresh.roleAId,
				{ type: 'stroke_points', strokeId: id, points: pointsArray(63) },
				now
			);
			fresh.engine.handle(fresh.roleAId, { type: 'stroke_end', strokeId: id }, now);
		}
		const lastId = 's7' as StrokeId;
		fresh.engine.handle(
			fresh.roleAId,
			{ type: 'stroke_start', strokeId: lastId, x: 0.5, y: 0.5 },
			now
		);
		for (let batchIndex = 0; batchIndex < 25; batchIndex++) {
			fresh.engine.handle(
				fresh.roleAId,
				{ type: 'stroke_points', strokeId: lastId, points: batch64 },
				now
			);
		}
		const fillRemainder = fresh.engine.handle(
			fresh.roleAId,
			{ type: 'stroke_points', strokeId: lastId, points: pointsArray(63) },
			now
		);
		expect(fillRemainder).toEqual([]);
		const roundOverflow = fresh.engine.handle(
			fresh.roleAId,
			{ type: 'stroke_points', strokeId: lastId, points: [{ x: 0.5, y: 0.5 }] },
			now
		);
		expectValidMessages(roundOverflow);
		expect(errorCodesFor(roundOverflow, fresh.roleAId)).toEqual(['limit_exceeded']);
		const roundSnap = fresh.engine.connect(fresh.tokens.get(fresh.roleAId)!, now).snapshot;
		const roundStrokes = roundSnap.match!.strokes;
		expect(roundStrokes).toHaveLength(8);
		expect(roundStrokes[7]!.points).toHaveLength(1664);
		expect(roundStrokes.reduce((total, stroke) => total + stroke.points.length, 0)).toBe(
			MAX_POINTS_PER_ROUND
		);

		const strokeEngine = setupPair();
		strokeEngine.engine.tick(T0 + 3000);
		for (let index = 0; index < MAX_STROKES_PER_ROUND; index++) {
			const id = `k${index}` as StrokeId;
			strokeEngine.engine.handle(
				strokeEngine.roleAId,
				{ type: 'stroke_start', strokeId: id, x: 0.5, y: 0.5 },
				now
			);
			strokeEngine.engine.handle(
				strokeEngine.roleAId,
				{ type: 'stroke_end', strokeId: id },
				now
			);
		}
		const strokeOverflow = strokeEngine.engine.handle(
			strokeEngine.roleAId,
			{ type: 'stroke_start', strokeId: 'k_extra' as StrokeId, x: 0.5, y: 0.5 },
			now
		);
		expectValidMessages(strokeOverflow);
		expect(errorCodesFor(strokeOverflow, strokeEngine.roleAId)).toEqual(['limit_exceeded']);
		const strokeSnap = strokeEngine.engine.connect(
			strokeEngine.tokens.get(strokeEngine.roleAId)!,
			now
		).snapshot;
		expect(strokeSnap.match!.strokes).toHaveLength(MAX_STROKES_PER_ROUND);
	});

	it('persists stroke points by append with linear payloads', () => {
		const repo = new CountingRepository();
		const { engine, roleAId } = setupPair({ repository: repo });
		engine.tick(T0 + 3000);
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'lin1' as StrokeId, x: 0.3, y: 0.3 },
				T0 + 4000
			)
		).toEqual([]);
		let now = T0 + 4100;
		for (let batch = 0; batch < 4; batch++) {
			expect(
				engine.handle(
					roleAId,
					{
						type: 'stroke_points',
						strokeId: 'lin1' as StrokeId,
						points: pointsArray(MAX_BATCH_POINTS)
					},
					now
				)
			).toEqual([]);
			now += 100;
		}
		expect(
			engine.handle(roleAId, { type: 'stroke_end', strokeId: 'lin1' as StrokeId }, now)
		).toEqual([]);

		expect(repo.createStrokeCalls).toBe(1);
		expect(repo.appendCalls).toBe(4);
		expect(repo.endCalls).toBe(1);
		expect(repo.appendPayloadPoints).toEqual([
			MAX_BATCH_POINTS,
			MAX_BATCH_POINTS,
			MAX_BATCH_POINTS,
			MAX_BATCH_POINTS
		]);
		const totalSerialized =
			repo.appendPayloadPoints.reduce((sum, n) => sum + n, 0) + repo.createStrokeCalls;
		expect(totalSerialized).toBe(1 + 4 * MAX_BATCH_POINTS);
	});

	it('keeps scribble strokes private when the match is abandoned during scribble', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair({ scribbleMs: 30000 });
		engine.tick(T0 + 3000);
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 'sec1' as StrokeId, x: 0.3, y: 0.3 },
				T0 + 4000
			)
		).toEqual([]);
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_points', strokeId: 'sec1' as StrokeId, points: [{ x: 0.4, y: 0.4 }] },
				T0 + 4100
			)
		).toEqual([]);
		expect(engine.handle(roleAId, { type: 'stroke_end', strokeId: 'sec1' as StrokeId }, T0 + 4200)).toEqual(
			[]
		);

		engine.disconnect(roleAId, T0 + 5000);
		const graceExpiry = T0 + 5000 + 15000;
		const expired = engine.tick(graceExpiry);
		expectValidMessages(expired);
		const finisherAbandoned = lastSnapshotFor(expired, roleBId);
		expect(finisherAbandoned.match!.phase).toBe('abandoned');
		expect(finisherAbandoned.match!.abandonedReason).toBe('disconnect');
		expect(finisherAbandoned.match!.strokes).toEqual([]);
		const scribblerAbandoned = lastSnapshotFor(expired, roleAId);
		expect(scribblerAbandoned.match!.strokes.map((stroke) => stroke.id)).toEqual(['sec1']);

		const finisherReconnect = engine.connect(tokens.get(roleBId)!, graceExpiry + 100);
		expect(finisherReconnect.snapshot.match!.phase).toBe('abandoned');
		expect(finisherReconnect.snapshot.match!.strokes).toEqual([]);
	});

	it('advances phases first and rejects late strokes against the new phase', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair();
		engine.tick(T0 + 3000);
		expect(
			engine.handle(
				roleAId,
				{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.2, y: 0.2 },
				T0 + 3100
			)
		).toEqual([]);

		const lateEffects = engine.handle(
			roleAId,
			{ type: 'stroke_points', strokeId: 's1' as StrokeId, points: [{ x: 0.3, y: 0.3 }] },
			T0 + 18000
		);
		expectValidMessages(lateEffects);
		const snapshotEffects = lateEffects.filter((effect) => effect.message.type === 'snapshot');
		expect(snapshotEffects).toHaveLength(2);
		expect(lateEffects[lateEffects.length - 1]!.message).toMatchObject({
			type: 'error',
			code: 'not_drawing'
		});
		const transitionView = lastSnapshotFor(lateEffects, roleBId);
		expect(transitionView.match!.phase).toBe('round1_draw');
		expect(transitionView.match!.phaseStartedAt).toBe(T0 + 18000);
		expect(transitionView.match!.phaseDeadline).toBe(T0 + 63000);
		expect(transitionView.match!.strokes).toHaveLength(1);
		expect(transitionView.match!.strokes[0]!.points).toEqual([{ x: 0.2, y: 0.2, t: 100 }]);
		expect(errorCodesFor(lateEffects, roleAId)).toEqual(['not_drawing']);

		const drawStart = engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f1' as StrokeId, x: 0.4, y: 0.4 },
			T0 + 18100
		);
		expectValidMessages(drawStart);
		expect(drawStart).toEqual([
			{
				target: roleAId,
				message: {
					type: 'stroke',
					event: {
						kind: 'start',
						strokeId: 'f1',
						round: 1,
						drawKind: 'finish',
						point: { x: 0.4, y: 0.4, t: 100 }
					}
				}
			}
		]);

		const draft = engine.connect(tokens.get(roleAId)!, T0 + 18200).snapshot;
		expect(draft.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
	});
});

describe('GameEngine reconnect and disconnect grace', () => {
	it('restores the full snapshot on reconnect within grace without pausing the clock', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair();
		const drawStart = T0 + 18000;
		engine.tick(T0 + 3000);

		const scribbleAt = T0 + 3500;
		engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.2, y: 0.2 },
			scribbleAt
		);
		engine.handle(
			roleAId,
			{ type: 'stroke_points', strokeId: 's1' as StrokeId, points: [{ x: 0.3, y: 0.3 }] },
			scribbleAt + 100
		);
		engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as StrokeId }, scribbleAt + 200);

		const toDraw = engine.tick(drawStart);
		expectValidMessages(toDraw);
		const drawAt = drawStart + 1000;
		engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f1' as StrokeId, x: 0.4, y: 0.4 },
			drawAt
		);
		engine.handle(
			roleBId,
			{
				type: 'stroke_points',
				strokeId: 'f1' as StrokeId,
				points: [
					{ x: 0.5, y: 0.5 },
					{ x: 0.6, y: 0.6 }
				]
			},
			drawAt + 500
		);

		const disconnectAt = drawAt + 1000;
		const disconnectEffects = engine.disconnect(roleBId, disconnectAt);
		expectValidMessages(disconnectEffects);
		const opponentSnapshot = lastSnapshotFor(disconnectEffects, roleAId);
		expect(opponentSnapshot.match!.phase).toBe('round1_draw');
		expect(opponentSnapshot.match!.phaseDeadline).toBe(drawStart + 45000);
		expect(opponentSnapshot.match!.opponent.online).toBe(false);
		expect(engine.nextDeadline()).toBe(disconnectAt + 15000);

		const reconnectAt = disconnectAt + 5000;
		const reconnected = engine.connect(tokens.get(roleBId)!, reconnectAt);
		expectValidMessages(reconnected.effects);
		const selfSnap = reconnected.snapshot;
		expect(selfSnap.self.playerId).toBe(roleBId);
		expect(selfSnap.match!.phase).toBe('round1_draw');
		expect(selfSnap.match!.phaseDeadline).toBe(drawStart + 45000);
		expect(selfSnap.match!.self.roundRole).toBe('B');
		expect(selfSnap.match!.self.canDraw).toBe(true);
		expect(selfSnap.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
		expect(selfSnap.match!.strokes[0]).toEqual({
			id: 's1',
			round: 1,
			kind: 'scribble',
			points: [
				{ x: 0.2, y: 0.2, t: 500 },
				{ x: 0.3, y: 0.3, t: 600 }
			]
		});
		expect(selfSnap.match!.strokes[1]!.kind).toBe('finish');
		expect(selfSnap.match!.strokes[1]!.points).toEqual([
			{ x: 0.4, y: 0.4, t: 1000 },
			{ x: 0.5, y: 0.5, t: 1500 },
			{ x: 0.6, y: 0.6, t: 1500 }
		]);

		const opponentEffect = lastSnapshotFor(reconnected.effects, roleAId);
		expect(opponentEffect.match!.opponent.online).toBe(true);
		expect(opponentEffect.match!.strokes).toHaveLength(2);
		expect(engine.nextDeadline()).toBe(drawStart + 45000);

		const resumeEffects = engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f2' as StrokeId, x: 0.7, y: 0.7 },
			reconnectAt + 100
		);
		expectValidMessages(resumeEffects);
		expect(errorCodesFor(resumeEffects, roleBId)).toEqual([]);
		const resumedForOpponent = resumeEffects.find(
			(effect) => effect.target === roleAId && effect.message.type === 'stroke'
		);
		expect(resumedForOpponent?.message).toEqual({
			type: 'stroke',
			event: {
				kind: 'start',
				strokeId: 'f2',
				round: 1,
				drawKind: 'finish',
				point: { x: 0.7, y: 0.7, t: reconnectAt + 100 - drawStart }
			}
		});
		engine.handle(roleBId, { type: 'stroke_end', strokeId: 'f2' as StrokeId }, reconnectAt + 200);

		const revealAt = drawStart + 45000;
		const toReveal = engine.tick(revealAt);
		expectValidMessages(toReveal);
		const revealSnap = lastSnapshotFor(toReveal, roleBId);
		expect(revealSnap.match!.phase).toBe('round1_reveal');
		expect(revealSnap.match!.phaseStartedAt).toBe(revealAt);
		expect(revealSnap.match!.phaseDeadline).toBe(revealAt + 10000);
		expect(revealSnap.match!.strokes).toHaveLength(3);
		expect(revealSnap.match!.opponent.online).toBe(true);
	});

	it('advances the phase clock while offline then abandons at grace expiry', () => {
		const { engine, a, b } = setupPair();
		const disconnectedId = a.playerId;
		const opponentId = b.playerId;

		const disconnectEffects = engine.disconnect(disconnectedId, T0);
		expectValidMessages(disconnectEffects);
		const opponentView = lastSnapshotFor(disconnectEffects, opponentId);
		expect(opponentView.match!.phase).toBe('matched');
		expect(opponentView.match!.phaseDeadline).toBe(T0 + 3000);
		expect(opponentView.match!.opponent.online).toBe(false);
		expect(engine.nextDeadline()).toBe(T0 + 3000);

		const toScribble = engine.tick(T0 + 3000);
		expectValidMessages(toScribble);
		const scribbleView = lastSnapshotFor(toScribble, opponentId);
		expect(scribbleView.match!).toMatchObject({
			phase: 'round1_scribble',
			phaseStartedAt: T0 + 3000,
			phaseDeadline: T0 + 18000
		});
		expect(scribbleView.match!.opponent.online).toBe(false);
		expect(engine.nextDeadline()).toBe(T0 + 15000);

		expect(engine.tick(T0 + 14999)).toEqual([]);
		const expired = engine.tick(T0 + 15000);
		expectValidMessages(expired);
		const abandoned = lastSnapshotFor(expired, opponentId);
		expect(abandoned.match!).toMatchObject({
			phase: 'abandoned',
			abandonedReason: 'disconnect',
			round: 1,
			phaseStartedAt: T0 + 3000,
			phaseDeadline: null,
			strokes: []
		});
		expect(abandoned.match!.self.canDraw).toBe(false);
		expect(engine.nextDeadline()).toBeNull();
		expect(engine.tick(T0 + 60000)).toEqual([]);
	});

	it('abandons before reconnect at grace expiry, exposes strokes, and allows fresh queueing', () => {
		const { engine, a, b, snapA, tokens, roleAId, roleBId } = setupPair();
		const oldMatchId = snapA.match!.id;
		engine.tick(T0 + 3000);
		engine.handle(
			roleAId,
			{ type: 'stroke_start', strokeId: 's1' as StrokeId, x: 0.25, y: 0.25 },
			T0 + 4000
		);
		engine.handle(roleAId, { type: 'stroke_end', strokeId: 's1' as StrokeId }, T0 + 4100);
		engine.tick(T0 + 18000);
		engine.handle(
			roleBId,
			{ type: 'stroke_start', strokeId: 'f1' as StrokeId, x: 0.75, y: 0.75 },
			T0 + 18500
		);

		const disconnectAt = T0 + 19000;
		const disconnectEffects = engine.disconnect(roleBId, disconnectAt);
		expectValidMessages(disconnectEffects);
		const graceExpiry = disconnectAt + 15000;
		expect(engine.nextDeadline()).toBe(graceExpiry);
		expect(engine.tick(graceExpiry - 1)).toEqual([]);

		const reconnectAtExpiry = engine.connect(tokens.get(roleBId)!, graceExpiry);
		expectValidMessages(reconnectAtExpiry.effects);
		const selfSnap = reconnectAtExpiry.snapshot;
		expect(selfSnap.match).not.toBeNull();
		expect(selfSnap.match!.phase).toBe('abandoned');
		expect(selfSnap.match!.abandonedReason).toBe('disconnect');
		expect(selfSnap.match!.phaseDeadline).toBeNull();
		expect(selfSnap.match!.round).toBe(1);
		expect(selfSnap.match!.category).toBe(snapA.match!.category);
		expect(selfSnap.match!.self.alias).toBe(snapA.match!.self.alias);
		expect(selfSnap.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
		expect(selfSnap.match!.strokes[0]!.kind).toBe('scribble');
		expect(selfSnap.match!.strokes[1]!.kind).toBe('finish');

		const opponentAbandonSnap = lastSnapshotFor(reconnectAtExpiry.effects, roleAId);
		expect(opponentAbandonSnap.match!.phase).toBe('abandoned');
		expect(opponentAbandonSnap.match!.strokes.map((stroke) => stroke.id)).toEqual(['s1', 'f1']);
		expect(engine.nextDeadline()).toBeNull();

		const requeueB = engine.handle(roleBId, { type: 'queue_join' }, graceExpiry + 1000);
		expectValidMessages(requeueB);
		const queuedSnap = lastSnapshotFor(requeueB, roleBId);
		expect(queuedSnap.match).toBeNull();
		expect(queuedSnap.self).toMatchObject({ queued: true, alias: null, queueSize: 1 });

		const requeueA = engine.handle(roleAId, { type: 'queue_join' }, graceExpiry + 1000);
		expectValidMessages(requeueA);
		const freshA = lastSnapshotFor(requeueA, roleAId);
		expect(freshA.match).not.toBeNull();
		expect(freshA.match!.id).not.toBe(oldMatchId);
		expect(freshA.match!).toMatchObject({
			phase: 'matched',
			round: 1,
			phaseStartedAt: graceExpiry + 1000,
			phaseDeadline: graceExpiry + 1000 + 3000
		});
	});

	it('observes abandoned when reconnecting after grace expiry', () => {
		const { engine, a } = setupPair();
		const disconnectAt = T0 + 500;
		engine.disconnect(a.playerId, disconnectAt);
		const afterExpiry = engine.connect(a.token, disconnectAt + 15000 + 1);
		expectValidMessages(afterExpiry.effects);
		expect(afterExpiry.snapshot.match!.phase).toBe('abandoned');
		expect(afterExpiry.snapshot.match!.abandonedReason).toBe('disconnect');
		expect(afterExpiry.snapshot.match!.phaseDeadline).toBeNull();
		expect(afterExpiry.snapshot.match!.round).toBe(1);
		expect(engine.nextDeadline()).toBeNull();
	});
});

describe('GameEngine submissions', () => {
	it('validates and locks label and bet submissions with safe errors and unchanged revisions', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair({ categories: ['animal', 'food'] });
		const beforeMatched = engine.connect(tokens.get(roleBId)!, T0 + 10).snapshot.revision;
		const matchedLabel = engine.handle(
			roleBId,
			{ type: 'label_submit', label: 'EarlyLabel' },
			T0 + 10
		);
		expect(errorCodesFor(matchedLabel, roleBId)).toEqual(['wrong_phase']);
		const matchedBet = engine.handle(
			roleAId,
			{ type: 'bet_submit', guess: 'EarlyBet' },
			T0 + 10
		);
		expect(errorCodesFor(matchedBet, roleAId)).toEqual(['wrong_phase']);
		expect(engine.connect(tokens.get(roleBId)!, T0 + 10).snapshot.revision).toBe(beforeMatched);

		engine.tick(T0 + 18000);
		const revisionAtDraw = engine.connect(tokens.get(roleBId)!, T0 + 18001).snapshot.revision;

		const wrongRoleLabel = engine.handle(
			roleAId,
			{ type: 'label_submit', label: 'SneakyLabel' },
			T0 + 18010
		);
		expectValidMessages(wrongRoleLabel);
		expect(errorCodesFor(wrongRoleLabel, roleAId)).toEqual(['wrong_role']);
		const wrongRoleBet = engine.handle(
			roleBId,
			{ type: 'bet_submit', guess: 'SneakyGuess' },
			T0 + 18010
		);
		expect(errorCodesFor(wrongRoleBet, roleBId)).toEqual(['wrong_role']);

		const invalidCases: Array<[typeof roleBId, 'label_submit' | 'bet_submit', string]> = [
			[roleBId, 'label_submit', '   '],
			[roleBId, 'label_submit', 'x'.repeat(41)],
			[roleAId, 'bet_submit', ''],
			[roleAId, 'bet_submit', 'y'.repeat(41)]
		];
		const rejected: Effect[] = [...wrongRoleLabel, ...wrongRoleBet, ...matchedLabel, ...matchedBet];
		for (const [playerId, type, text] of invalidCases) {
			const effects = engine.handle(
				playerId,
				type === 'label_submit' ? { type, label: text } : { type, guess: text },
				T0 + 18020
			);
			expectValidMessages(effects);
			expect(errorCodesFor(effects, playerId)).toEqual(['invalid_submission']);
			rejected.push(...effects);
		}
		expect(engine.connect(tokens.get(roleBId)!, T0 + 18020).snapshot.revision).toBe(revisionAtDraw);
		const rejectedJson = JSON.stringify(rejected);
		expect(rejectedJson).not.toContain('Sneaky');
		expect(rejectedJson).not.toContain('Early');
		expect(rejectedJson).not.toContain('x'.repeat(10));
		expect(rejectedJson).not.toContain('y'.repeat(10));

		const labelEffects = engine.handle(
			roleBId,
			{ type: 'label_submit', label: '  Ice   Cream!  ' },
			T0 + 18100
		);
		expectValidMessages(labelEffects);
		const labelViewB = lastSnapshotFor(labelEffects, roleBId);
		const labelViewA = lastSnapshotFor(labelEffects, roleAId);
		expect(labelViewB.match!.self.submission).toEqual({
			submitted: true,
			text: 'Ice   Cream!'
		});
		expect(labelViewA.match!.self.submission).toEqual({ submitted: false, text: null });
		const revisionAfterLabel = labelViewB.revision;
		expect(revisionAfterLabel).toBeGreaterThan(revisionAtDraw);

		const duplicateLabel = engine.handle(
			roleBId,
			{ type: 'label_submit', label: 'SecondLabel' },
			T0 + 18110
		);
		expect(errorCodesFor(duplicateLabel, roleBId)).toEqual(['duplicate_submission']);
		expect(JSON.stringify(duplicateLabel)).not.toContain('SecondLabel');
		expect(engine.connect(tokens.get(roleBId)!, T0 + 18110).snapshot.revision).toBe(
			revisionAfterLabel
		);
		expect(engine.connect(tokens.get(roleBId)!, T0 + 18110).snapshot.match!.self.submission).toEqual({
			submitted: true,
			text: 'Ice   Cream!'
		});

		const betEffects = engine.handle(roleAId, { type: 'bet_submit', guess: ' ice cream ' }, T0 + 18200);
		expectValidMessages(betEffects);
		expect(lastSnapshotFor(betEffects, roleAId).match!.self.submission).toEqual({
			submitted: true,
			text: 'ice cream'
		});
		const revisionAfterBet = lastSnapshotFor(betEffects, roleAId).revision;
		expect(revisionAfterBet).toBeGreaterThan(revisionAfterLabel);

		const duplicateBet = engine.handle(
			roleAId,
			{ type: 'bet_submit', guess: 'SecondGuess' },
			T0 + 18210
		);
		expect(errorCodesFor(duplicateBet, roleAId)).toEqual(['duplicate_submission']);
		expect(JSON.stringify(duplicateBet)).not.toContain('SecondGuess');
		expect(engine.connect(tokens.get(roleAId)!, T0 + 18210).snapshot.revision).toBe(
			revisionAfterBet
		);
	});

	it('rejects submissions whose normalized text is empty', () => {
		const { engine, tokens, roleAId, roleBId } = setupPair({ categories: ['animal', 'food'] });
		engine.tick(T0 + 18000);
		const revisionAtDraw = engine.connect(tokens.get(roleBId)!, T0 + 18001).snapshot.revision;

		const punctuationLabel = engine.handle(
			roleBId,
			{ type: 'label_submit', label: '  !!!  ' },
			T0 + 18010
		);
		const punctuationBet = engine.handle(
			roleAId,
			{ type: 'bet_submit', guess: '...' },
			T0 + 18010
		);
		expectValidMessages(punctuationLabel);
		expectValidMessages(punctuationBet);
		expect(errorCodesFor(punctuationLabel, roleBId)).toEqual(['invalid_submission']);
		expect(errorCodesFor(punctuationBet, roleAId)).toEqual(['invalid_submission']);
		const rejectedJson = JSON.stringify([...punctuationLabel, ...punctuationBet]);
		expect(rejectedJson).not.toContain('!!!');
		expect(rejectedJson).not.toContain('...');
		expect(engine.connect(tokens.get(roleBId)!, T0 + 18020).snapshot.revision).toBe(revisionAtDraw);
	});

	it('keeps pre-reveal submissions private and reveals both texts on resolution', () => {
		const { engine, tokens, roleAId, roleBId, snapA } = setupPair({ categories: ['animal', 'food'] });
		const category = snapA.match!.category!;
		engine.tick(T0 + 18000);
		expect(errorCodesFor(engine.handle(roleBId, { type: 'label_submit', label: 'Zebra' }, T0 + 18100), roleBId)).toEqual([]);
		expect(errorCodesFor(engine.handle(roleAId, { type: 'bet_submit', guess: 'giraffe' }, T0 + 18200), roleAId)).toEqual([]);

		const viewA = engine.connect(tokens.get(roleAId)!, T0 + 18300);
		const viewB = engine.connect(tokens.get(roleBId)!, T0 + 18300);
		const jsonA = JSON.stringify(viewA.snapshot.match);
		const jsonB = JSON.stringify(viewB.snapshot.match);
		expect(jsonA).not.toContain('Zebra');
		expect(jsonA).not.toContain('zebra');
		expect(jsonA).not.toContain('"roundResult":{"');
		expect(jsonB).not.toContain('giraffe');
		expect(jsonB).not.toContain('Giraffe');
		expect(jsonB).not.toContain('"roundResult":{"');
		expect(jsonA).toContain('"completedRounds":[]');
		expect(jsonB).toContain('"completedRounds":[]');
		expect(viewA.snapshot.match!.self.submission).toEqual({
			submitted: true,
			text: 'giraffe'
		});
		expect(viewB.snapshot.match!.self.submission).toEqual({
			submitted: true,
			text: 'Zebra'
		});

		const toReveal = engine.tick(T0 + 63000);
		expectValidMessages(toReveal);
		const revealA = lastSnapshotFor(toReveal, roleAId);
		const revealB = lastSnapshotFor(toReveal, roleBId);
		const expected = {
			round: 1,
			category,
			label: 'Zebra',
			guess: 'giraffe',
			outcome: 'incorrect'
		};
		expect(revealA.match!.roundResult).toEqual(expected);
		expect(revealB.match!.roundResult).toEqual(expected);
		expect(revealA.match!.completedRounds).toEqual([expected]);
		expect(revealB.match!.completedRounds).toEqual([expected]);
		const revisionAtReveal = revealA.revision;

		const lateLabel = engine.handle(roleBId, { type: 'label_submit', label: 'Later' }, T0 + 64000);
		const lateBet = engine.handle(roleAId, { type: 'bet_submit', guess: 'later' }, T0 + 64000);
		expect(errorCodesFor(lateLabel, roleBId)).toEqual(['late_submission']);
		expect(errorCodesFor(lateBet, roleAId)).toEqual(['late_submission']);
		expect(JSON.stringify([...lateLabel, ...lateBet])).not.toContain('Later');
		expect(JSON.stringify([...lateLabel, ...lateBet])).not.toContain('later');
		expect(engine.connect(tokens.get(roleAId)!, T0 + 64000).snapshot.revision).toBe(revisionAtReveal);

		const toRound2 = engine.tick(T0 + 73000);
		expectValidMessages(toRound2);
		const round2A = lastSnapshotFor(toRound2, roleAId);
		const round2B = lastSnapshotFor(toRound2, roleBId);
		expect(round2A.match!.phase).toBe('round2_scribble');
		expect(round2A.match!.category).not.toBe(category);
		expect(round2A.match!.roundResult).toBeNull();
		expect(round2A.match!.completedRounds).toEqual([expected]);
		expect(round2A.match!.self.submission).toEqual({ submitted: false, text: null });
		expect(round2B.match!.self.submission).toEqual({ submitted: false, text: null });
		expect(round2A.match!.self.roundRole).toBe('B');
		expect(round2B.match!.self.roundRole).toBe('A');
	});

	it('resolves correct, incorrect, no_label, and no_bet with no_label precedence', () => {
		const runRound = (label?: string, guess?: string) => {
			const { engine, roleAId, roleBId, snapA } = setupPair({ categories: ['animal', 'food'] });
			engine.tick(T0 + 18000);
			if (label !== undefined) {
				engine.handle(roleBId, { type: 'label_submit', label }, T0 + 18100);
			}
			if (guess !== undefined) {
				engine.handle(roleAId, { type: 'bet_submit', guess }, T0 + 18200);
			}
			const effects = engine.tick(T0 + 63000);
			expectValidMessages(effects);
			return {
				engine,
				roleAId,
				roleBId,
				category: snapA.match!.category!,
				snapshot: lastSnapshotFor(effects, roleAId)
			};
		};

		const noLabelWithBet = runRound(undefined, 'cat');
		expect(noLabelWithBet.snapshot.match!.roundResult).toEqual({
			round: 1,
			category: noLabelWithBet.category,
			label: null,
			guess: 'cat',
			outcome: 'no_label'
		});

		const noLabelNoBet = runRound();
		expect(noLabelNoBet.snapshot.match!.roundResult).toEqual({
			round: 1,
			category: noLabelNoBet.category,
			label: null,
			guess: null,
			outcome: 'no_label'
		});

		const noBet = runRound('Cat');
		expect(noBet.snapshot.match!.roundResult).toEqual({
			round: 1,
			category: noBet.category,
			label: 'Cat',
			guess: null,
			outcome: 'no_bet'
		});

		const correct = runRound('  Ice   Cream! ', 'ice cream');
		expect(correct.snapshot.match!.roundResult).toEqual({
			round: 1,
			category: correct.category,
			label: 'Ice   Cream!',
			guess: 'ice cream',
			outcome: 'correct'
		});

		const incorrect = runRound('cat', 'cats');
		expect(incorrect.snapshot.match!.roundResult).toEqual({
			round: 1,
			category: incorrect.category,
			label: 'cat',
			guess: 'cats',
			outcome: 'incorrect'
		});

		const completed = incorrect.engine.tick(T0 + 73000);
		expect(completed.length).toBeGreaterThan(0);
		const round2A = incorrect.roleBId;
		expect(errorCodesFor(incorrect.engine.handle(round2A, { type: 'label_submit', label: 'x' }, T0 + 150000), round2A)).toEqual(['late_submission']);
	});
});

describe('protocol parsing', () => {
	it('accepts representative valid client frames', () => {
		const cases: Array<[string, Record<string, unknown>]> = [
			['{"type":"hello"}', { type: 'hello' }],
			[JSON.stringify({ type: 'hello', token: 'tok_1' }), { type: 'hello', token: 'tok_1' }],
			[JSON.stringify({ type: 'queue_join' }), { type: 'queue_join' }],
			[JSON.stringify({ type: 'queue_leave' }), { type: 'queue_leave' }],
			[
				JSON.stringify({ type: 'stroke_start', strokeId: 's_1', x: 0.5, y: 0.25 }),
				{ type: 'stroke_start', strokeId: 's_1', x: 0.5, y: 0.25 }
			],
			[
				JSON.stringify({ type: 'stroke_points', strokeId: 's_1', points: pointsArray(MAX_BATCH_POINTS) }),
				{ type: 'stroke_points', strokeId: 's_1', points: pointsArray(MAX_BATCH_POINTS) }
			],
			[JSON.stringify({ type: 'stroke_end', strokeId: 's_1' }), { type: 'stroke_end', strokeId: 's_1' }],
			[JSON.stringify({ type: 'ping' }), { type: 'ping' }]
		];
		for (const [raw, expected] of cases) {
			const parsed = parseClientMessage(raw);
			expect(parsed.ok).toBe(true);
			if (parsed.ok) expect(parsed.value).toEqual(expected);
		}
	});

	it('rejects representative malformed client frames', () => {
		const malformed = [
			'',
			'{',
			'null',
			'[]',
			JSON.stringify({ type: 'unknown' }),
			JSON.stringify({ type: 'hello', token: '' }),
			JSON.stringify({ type: 'hello', token: 'x'.repeat(129) }),
			JSON.stringify({ type: 'stroke_start', strokeId: 'bad id!', x: 0.5, y: 0.5 }),
			JSON.stringify({ type: 'stroke_start', strokeId: 'x'.repeat(65), x: 0.5, y: 0.5 }),
			JSON.stringify({ type: 'stroke_start', strokeId: 's1', x: 1.2, y: 0.5 }),
			JSON.stringify({ type: 'stroke_start', strokeId: 's1', x: 0.5, y: -0.1 }),
			JSON.stringify({ type: 'stroke_start', strokeId: 's1', x: 0.5 }),
			JSON.stringify({ type: 'stroke_points', strokeId: 's1', points: [] }),
			JSON.stringify({
				type: 'stroke_points',
				strokeId: 's1',
				points: pointsArray(MAX_BATCH_POINTS + 1)
			}),
			JSON.stringify({
				type: 'stroke_points',
				strokeId: 's1',
				points: [{ x: 2, y: 0.5 }]
			}),
			JSON.stringify({ type: 'stroke_end' })
		];
		for (const raw of malformed) {
			expect(parseClientMessage(raw).ok, raw).toBe(false);
		}
	});
});
