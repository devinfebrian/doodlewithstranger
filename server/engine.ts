import { createHash } from 'node:crypto';
import {
	GAME_PHASES,
	MAX_BATCH_POINTS,
	MAX_POINTS_PER_ROUND,
	MAX_POINTS_PER_STROKE,
	MAX_STROKES_PER_ROUND,
	drawKindForPhase,
	type ClientMessage,
	type ClipId,
	type DrawKind,
	type GamePhase,
	type MatchId,
	type PlayerId,
	type ReconnectToken,
	type RoundNumber,
	type RoundResultView,
	type RoundRole,
	type ServerErrorCode,
	type ServerMessage,
	type Snapshot,
	type StrokeEvent,
	type StrokeId,
	type StrokePoint,
	type StrokeView
} from '../src/lib/protocol';
import type {
	AbandonedReason,
	CreateParticipantRecord,
	GameRepository,
	MatchStatus,
	ParticipantRoleRecord,
	PersistedBet,
	PersistedClip,
	PersistedLabel,
	PersistedMatch,
	PersistedMatchState,
	PersistedParticipantRecord,
	PersistedRoundRecord,
	PersistedRoundResolution
} from './repository';
import {
	resolveOutcome,
	toRoundResultView,
	validateSubmission,
	type SubmissionKind,
	type SubmissionState
} from './submissions';
import { buildMatchClip } from './clips';
import { buildMatchView, clonePoint, cloneStroke, opponentOf, roundStrokes } from './views';

export interface EngineOptions {
	readyMs?: number;
	scribbleMs?: number;
	drawMs?: number;
	revealMs?: number;
	reconnectGraceMs?: number;
	categories?: readonly string[];
	rng?: () => number;
	newId?: () => string;
	newToken?: () => string;
	newClipId?: () => string;
	repository?: GameRepository;
}

export type Effect = { target: PlayerId; message: ServerMessage };
export type GameCommand = Exclude<ClientMessage, { type: 'hello' } | { type: 'ping' }>;

const DEFAULT_CATEGORIES = ['animal', 'food', 'vehicle', 'object', 'place', 'nature'] as const;

const ALIAS_LISTS: readonly [readonly string[], readonly string[]] = [
	[
		'Otter',
		'Panda',
		'Comet',
		'Maple',
		'Sorbet',
		'Waffle',
		'Cobalt',
		'Zephyr',
		'Juniper',
		'Pixel',
		'Echo',
		'Nova',
		'Tango',
		'Cricket',
		'Doodle',
		'Fable',
		'Gizmo',
		'Hazel',
		'Indigo',
		'Jigsaw',
		'Kettle',
		'Lagoon',
		'Mosaic',
		'Nectar'
	],
	[
		'Badger',
		'Falcon',
		'Gecko',
		'Heron',
		'Ibis',
		'Jackal',
		'Koala',
		'Lemur',
		'Mantis',
		'Newt',
		'Ocelot',
		'Puffin',
		'Quokka',
		'Raven',
		'Salmon',
		'Tapir',
		'Urchin',
		'Viper',
		'Walrus',
		'Yak',
		'Zebra',
		'Bison',
		'Cobra',
		'Dingo'
	]
];

const NEXT_PHASE: Partial<Record<GamePhase, GamePhase>> = {
	matched: 'round1_scribble',
	round1_scribble: 'round1_draw',
	round1_draw: 'round1_reveal',
	round1_reveal: 'round2_scribble',
	round2_scribble: 'round2_draw',
	round2_draw: 'round2_reveal',
	round2_reveal: 'complete'
};

export type PersistedMatchVerdict = 'restore' | 'abandon-disconnect' | 'abandon-persistence';

export function classifyPersistedMatch(
	state: PersistedMatchState,
	now: number
): PersistedMatchVerdict {
	if (!GAME_PHASES.includes(state.match.phase)) return 'abandon-persistence';
	const terminal = isTerminalPhase(state.match.phase);
	if (state.match.status === 'complete') {
		return state.match.phase === 'complete' ? 'restore' : 'abandon-persistence';
	}
	if (state.match.status === 'abandoned') {
		return state.match.phase === 'abandoned' ? 'restore' : 'abandon-persistence';
	}
	if (terminal) return 'abandon-persistence';
	if (NEXT_PHASE[state.match.phase] === undefined) return 'abandon-persistence';
	if (state.match.phaseDeadline === null) return 'abandon-persistence';
	if (state.participants.length !== 2) return 'abandon-persistence';
	const [first, second] = state.participants;
	if (first.playerId === second.playerId) return 'abandon-persistence';
	if (first.role === second.role) return 'abandon-persistence';
	if (state.match.phaseDeadline <= now) return 'abandon-disconnect';
	return 'restore';
}

interface PlayerState {
	id: PlayerId;
	tokenHash: string;
	alias: string | null;
	queued: boolean;
	matchId: MatchId | null;
	online: boolean;
	offlineUntil: number | null;
}

interface StrokeMeta {
	playerId: PlayerId;
	startedAt: number;
	updatedAt: number;
	endedAt: number | null;
}

interface MatchState {
	id: MatchId;
	players: [PlayerId, PlayerId];
	roles: Map<PlayerId, RoundRole>;
	aliases: Map<PlayerId, string>;
	phase: GamePhase;
	round: RoundNumber;
	round1Category: string;
	round2Category: string;
	category: string;
	phaseStartedAt: number | null;
	phaseDeadline: number | null;
	createdAt: number;
	updatedAt: number;
	completedAt: number | null;
	abandonedAt: number | null;
	round1ScribblerId: PlayerId;
	round1Strokes: StrokeView[];
	round2Strokes: StrokeView[];
	roundPointCounts: [number, number];
	scribbleRevealed: [boolean, boolean];
	strokeMeta: Map<StrokeId, StrokeMeta>;
	activeStroke: StrokeView | null;
	labels: [SubmissionState | null, SubmissionState | null];
	bets: [SubmissionState | null, SubmissionState | null];
	results: [RoundResultView | null, RoundResultView | null];
	clipId: ClipId | null;
	abandonedReason: AbandonedReason | null;
}

const NOOP_REPOSITORY: GameRepository = {
	createMatch() {},
	saveMatch() {},
	createStroke() {},
	appendStrokePoints() {},
	endStroke() {},
	saveLabel() {},
	saveBet() {},
	resolveRound() {},
	listActiveMatchIds() {
		return [];
	},
	findLatestMatchIdByTokenHash() {
		return null;
	},
	loadMatchState() {
		throw new Error('No persisted match');
	},
	loadMatchIdentity() {
		return null;
	},
	abandonMatchById() {},
	close() {}
};

function isTerminalPhase(phase: GamePhase): boolean {
	return phase === 'complete' || phase === 'abandoned';
}

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function randomIndex(rng: () => number, length: number): number {
	const value = rng();
	if (!Number.isFinite(value) || value <= 0) return 0;
	const index = Math.floor(value * length);
	return Math.min(index, length - 1);
}

function pick<T>(items: readonly T[], rng: () => number): T {
	return items[randomIndex(rng, items.length)];
}

function roundCoordinate(value: number): number {
	return Math.round(value * 10000) / 10000;
}

function roundPointCount(match: MatchState): number {
	return match.roundPointCounts[match.round - 1];
}

function restoredSubmission(record: PersistedLabel | PersistedBet | null): SubmissionState | null {
	if (record === null) return null;
	if ('guess' in record) {
		return {
			playerId: record.playerId,
			text: record.guess,
			normalized: record.normalizedGuess,
			submittedAt: record.submittedAt
		};
	}
	return {
		playerId: record.playerId,
		text: record.text,
		normalized: record.normalizedText,
		submittedAt: record.submittedAt
	};
}

export class GameEngine {
	private readonly readyMs: number;
	private readonly scribbleMs: number;
	private readonly drawMs: number;
	private readonly revealMs: number;
	private readonly reconnectGraceMs: number;
	private readonly categories: readonly string[];
	private readonly rng: () => number;
	private readonly newId: () => string;
	private readonly newToken: () => string;
	private readonly newClipId: () => string;
	private readonly repository: GameRepository;

	private readonly players = new Map<PlayerId, PlayerState>();
	private readonly playersByTokenHash = new Map<string, PlayerId>();
	private readonly matches = new Map<MatchId, MatchState>();
	private readonly queue: PlayerId[] = [];
	private revision = 0;

	constructor(options: EngineOptions = {}) {
		this.readyMs = options.readyMs ?? 3000;
		this.scribbleMs = options.scribbleMs ?? 15000;
		this.drawMs = options.drawMs ?? 45000;
		this.revealMs = options.revealMs ?? 10000;
		this.reconnectGraceMs = options.reconnectGraceMs ?? 15000;
		this.categories =
			options.categories && options.categories.length > 0 ? options.categories : DEFAULT_CATEGORIES;
		this.rng = options.rng ?? Math.random;
		this.newId = options.newId ?? (() => globalThis.crypto.randomUUID());
		this.newToken = options.newToken ?? (() => globalThis.crypto.randomUUID());
		this.newClipId = options.newClipId ?? (() => globalThis.crypto.randomUUID());
		this.repository = options.repository ?? NOOP_REPOSITORY;
	}

	connect(
		token: string | undefined,
		now: number
	): { playerId: PlayerId; token: ReconnectToken; snapshot: Snapshot; effects: Effect[] } {
		const effects: Effect[] = [];
		this.advance(now, effects);

		if (token !== undefined) {
			const tokenHash = hashToken(token);
			const knownId = this.playersByTokenHash.get(tokenHash);
			let player = knownId !== undefined ? this.players.get(knownId) : undefined;
			if (!player) {
				this.restoreLatestForTokenHash(tokenHash, now);
				const restoredId = this.playersByTokenHash.get(tokenHash);
				player = restoredId !== undefined ? this.players.get(restoredId) : undefined;
			}
			if (player) {
				const changed = !player.online || player.offlineUntil !== null;
				player.online = true;
				player.offlineUntil = null;
				if (changed) this.revision++;

				const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
				if (match && !isTerminalPhase(match.phase)) {
					const opponentId = opponentOf(match.players, player.id);
					this.pushSnapshot(opponentId, now, effects);
				}
				return {
					playerId: player.id,
					token: token as ReconnectToken,
					snapshot: this.snapshotFor(player, now),
					effects
				};
			}
		}

		const id = this.newId() as PlayerId;
		const freshToken = this.newToken() as ReconnectToken;
		const tokenHash = hashToken(freshToken);
		const player: PlayerState = {
			id,
			tokenHash,
			alias: null,
			queued: false,
			matchId: null,
			online: true,
			offlineUntil: null
		};
		this.players.set(id, player);
		this.playersByTokenHash.set(tokenHash, id);
		this.revision++;
		return { playerId: id, token: freshToken, snapshot: this.snapshotFor(player, now), effects };
	}

	disconnect(playerId: PlayerId, now: number): Effect[] {
		const effects: Effect[] = [];
		this.advance(now, effects);

		const player = this.players.get(playerId);
		if (!player) return effects;

		if (player.queued) {
			this.removeFromQueue(playerId);
			player.queued = false;
			player.online = false;
			player.offlineUntil = null;
			this.revision++;
			this.emitQueueSnapshots(now, effects);
			return effects;
		}

		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match) {
			if (player.online) {
				player.online = false;
				this.revision++;
			}
			return effects;
		}

		if (isTerminalPhase(match.phase)) {
			if (player.online) {
				player.online = false;
				this.revision++;
				this.emitMatchSnapshots(match, now, effects);
			}
			return effects;
		}

		if (!player.online) return effects;

		player.online = false;
		player.offlineUntil = now + this.reconnectGraceMs;
		this.revision++;
		if (match.activeStroke !== null && this.canDraw(match, playerId)) {
			const saved = this.flushActiveStroke(match, now, now, effects);
			if (!saved) return effects;
		}
		this.emitMatchSnapshots(match, now, effects);
		return effects;
	}

	handle(playerId: PlayerId, command: GameCommand, now: number): Effect[] {
		const effects: Effect[] = [];
		this.advance(now, effects);

		const player = this.players.get(playerId);
		if (!player) {
			this.pushError(playerId, 'not_authenticated', 'Player not connected', effects);
			return effects;
		}

		switch (command.type) {
			case 'queue_join':
				this.handleQueueJoin(player, now, effects);
				return effects;
			case 'queue_leave':
				this.handleQueueLeave(player, now, effects);
				return effects;
			case 'stroke_start':
				this.handleStrokeStart(player, command.strokeId, command.x, command.y, now, effects);
				return effects;
			case 'stroke_points':
				this.handleStrokePoints(player, command.strokeId, command.points, now, effects);
				return effects;
			case 'stroke_end':
				this.handleStrokeEnd(player, command.strokeId, now, effects);
				return effects;
			case 'label_submit':
				this.handleSubmission(player, 'label', command.label, now, effects);
				return effects;
			case 'bet_submit':
				this.handleSubmission(player, 'bet', command.guess, now, effects);
				return effects;
		}
		return effects;
	}

	tick(now: number): Effect[] {
		const effects: Effect[] = [];
		this.advance(now, effects);
		return effects;
	}

	recover(now: number): void {
		const ids = this.repository.listActiveMatchIds();
		for (const id of ids) {
			this.applyPersistedMatch(id, now, false);
		}
		this.advance(now, []);
	}

	private applyPersistedMatch(
		id: MatchId,
		now: number,
		restoreDeadIntoMemory: boolean,
		tokenHash?: string
	): void {
		let state: PersistedMatchState;
		try {
			state = this.repository.loadMatchState(id);
		} catch {
			try {
				this.repository.abandonMatchById(id, now, 'persistence');
			} catch {
				// Best-effort abandonment; never let one match block the rest.
			}
			if (!restoreDeadIntoMemory || tokenHash === undefined) return;
			let identity: ReturnType<GameRepository['loadMatchIdentity']>;
			try {
				identity = this.repository.loadMatchIdentity(id);
			} catch {
				return;
			}
			if (!identity) return;
			state = {
				match: this.abandonedMatch(identity.match, now, 'persistence'),
				participants: identity.participants,
				strokes: [],
				rounds: [
					{
						round: 1,
						category: identity.match.round1Category,
						label: null,
						bet: null,
						resolution: null
					},
					{
						round: 2,
						category: identity.match.round2Category,
						label: null,
						bet: null,
						resolution: null
					}
				],
				clipId: null
			};
			try {
				this.restoreMatchState(state, now, tokenHash);
			} catch {
				// Unreadable identity behaves as no match.
			}
			return;
		}
		const verdict = classifyPersistedMatch(state, now);
		if (verdict === 'abandon-persistence') {
			try {
				this.repository.abandonMatchById(id, now, 'persistence');
			} catch {
				// Still report abandoned when the caller restores dead matches.
			}
			if (!restoreDeadIntoMemory) return;
			state = { ...state, match: this.abandonedMatch(state.match, now, 'persistence') };
		} else if (verdict === 'abandon-disconnect') {
			try {
				this.closeOpenStrokes(state);
			} catch {
				// Still report abandoned when the caller restores dead matches.
			}
			try {
				this.persistAbandonedState(state, now, 'disconnect');
			} catch {
				// Best-effort persistence of the sweep.
			}
			if (!restoreDeadIntoMemory) return;
			state = { ...state, match: this.abandonedMatch(state.match, now, 'disconnect') };
		} else {
			try {
				this.closeOpenStrokes(state);
			} catch {
				// Open strokes stay flagged by their persisted endedAt; restore proceeds.
			}
		}
		try {
			this.restoreMatchState(state, now, tokenHash);
		} catch {
			// Unreadable restored state behaves as no match.
		}
	}

	nextDeadline(): number | null {
		let earliest: number | null = null;
		const consider = (time: number): void => {
			if (earliest === null || time < earliest) earliest = time;
		};

		for (const match of this.matches.values()) {
			if (isTerminalPhase(match.phase)) continue;
			if (match.phaseDeadline !== null) consider(match.phaseDeadline);
			for (const playerId of match.players) {
				const player = this.players.get(playerId);
				if (player && !player.online && player.offlineUntil !== null) {
					consider(player.offlineUntil);
				}
			}
		}
		return earliest;
	}

	private handleQueueJoin(player: PlayerState, now: number, effects: Effect[]): void {
		if (player.queued) return;

		if (player.matchId !== null) {
			const existing = this.matches.get(player.matchId);
			if (existing && !isTerminalPhase(existing.phase)) {
				this.pushError(player.id, 'already_in_match', 'Already in a match', effects);
				return;
			}
			const oldMatchId = player.matchId;
			player.matchId = null;
			this.maybeDeleteMatch(oldMatchId);
		}

		player.queued = true;
		player.alias = null;
		player.offlineUntil = null;
		this.queue.push(player.id);
		this.revision++;

		const created = this.pairQueue(now, effects);
		for (const match of created) this.emitMatchSnapshots(match, now, effects);
		this.emitQueueSnapshots(now, effects);
	}

	private handleQueueLeave(player: PlayerState, now: number, effects: Effect[]): void {
		if (!player.queued) {
			this.pushError(player.id, 'not_queued', 'Not in queue', effects);
			return;
		}
		this.removeFromQueue(player.id);
		player.queued = false;
		this.revision++;
		this.pushSnapshot(player.id, now, effects);
		this.emitQueueSnapshots(now, effects);
	}

	private handleStrokeStart(
		player: PlayerState,
		strokeId: StrokeId,
		x: number,
		y: number,
		now: number,
		effects: Effect[]
	): void {
		const match = this.drawingMatch(player);
		if (!match) {
			this.pushError(player.id, 'not_drawing', 'Not allowed to draw right now', effects);
			return;
		}
		if (match.activeStroke !== null) {
			this.pushError(player.id, 'stroke_in_progress', 'A stroke is already in progress', effects);
			return;
		}

		const strokes = roundStrokes(match);
		if (match.strokeMeta.has(strokeId)) {
			this.pushError(player.id, 'bad_message', 'Stroke id already used', effects);
			return;
		}
		if (
			strokes.length >= MAX_STROKES_PER_ROUND ||
			roundPointCount(match) >= MAX_POINTS_PER_ROUND
		) {
			this.pushError(player.id, 'limit_exceeded', 'Stroke limit exceeded', effects);
			return;
		}

		const kind = drawKindForPhase(match.phase);
		if (kind === null) {
			this.pushError(player.id, 'not_drawing', 'Not allowed to draw right now', effects);
			return;
		}

		const point: StrokePoint = {
			x: roundCoordinate(x),
			y: roundCoordinate(y),
			t: this.stampTime(match, now)
		};
		const stroke: StrokeView = {
			id: strokeId,
			round: match.round,
			kind,
			points: [point]
		};
		match.updatedAt = now;
		const meta: StrokeMeta = {
			playerId: player.id,
			startedAt: now,
			updatedAt: now,
			endedAt: null
		};
		if (
			!this.persistOrAbandon(match, now, effects, () =>
				this.repository.createStroke({
					matchId: match.id,
					strokeId,
					round: match.round,
					kind,
					playerId: player.id,
					firstPoint: clonePoint(point),
					startedAt: meta.startedAt,
					updatedAt: meta.updatedAt
				})
			)
		) {
			return;
		}
		strokes.push(stroke);
		match.roundPointCounts[match.round - 1]++;
		match.strokeMeta.set(strokeId, meta);
		match.activeStroke = stroke;
		this.revision++;

		if (kind === 'finish') {
			const event: StrokeEvent = {
				kind: 'start',
				strokeId,
				round: match.round,
				drawKind: kind,
				point: clonePoint(point)
			};
			this.pushStrokeEvent(match, player.id, event, effects);
		}
	}

	private handleStrokePoints(
		player: PlayerState,
		strokeId: StrokeId,
		rawPoints: readonly { x: number; y: number }[],
		now: number,
		effects: Effect[]
	): void {
		const match = this.drawingMatch(player);
		if (!match) {
			this.pushError(player.id, 'not_drawing', 'Not allowed to draw right now', effects);
			return;
		}
		const active = match.activeStroke;
		if (!active || active.id !== strokeId) {
			this.pushError(player.id, 'unknown_stroke', 'No active stroke with that id', effects);
			return;
		}
		if (rawPoints.length === 0) {
			this.pushError(player.id, 'bad_message', 'Empty point batch', effects);
			return;
		}

		if (
			rawPoints.length > MAX_BATCH_POINTS ||
			active.points.length + rawPoints.length > MAX_POINTS_PER_STROKE ||
			roundPointCount(match) + rawPoints.length > MAX_POINTS_PER_ROUND
		) {
			this.pushError(player.id, 'limit_exceeded', 'Point limit exceeded', effects);
			return;
		}

		const t = this.stampTime(match, now);
		const points: StrokePoint[] = rawPoints.map((point) => ({
			x: roundCoordinate(point.x),
			y: roundCoordinate(point.y),
			t
		}));
		const meta = match.strokeMeta.get(active.id);
		if (!meta) {
			this.failPersistence(match, now, effects);
			return;
		}
		if (
			!this.persistOrAbandon(match, now, effects, () =>
				this.repository.appendStrokePoints(match.id, active.id, points, now)
			)
		) {
			return;
		}
		active.points.push(...points);
		match.roundPointCounts[match.round - 1] += points.length;
		meta.updatedAt = now;
		match.updatedAt = now;
		this.revision++;

		if (drawKindForPhase(match.phase) === 'finish') {
			const event: StrokeEvent = {
				kind: 'append',
				strokeId: active.id,
				points: points.map(clonePoint)
			};
			this.pushStrokeEvent(match, player.id, event, effects);
		}
	}

	private handleStrokeEnd(
		player: PlayerState,
		strokeId: StrokeId,
		now: number,
		effects: Effect[]
	): void {
		const match = this.drawingMatch(player);
		if (!match) {
			this.pushError(player.id, 'not_drawing', 'Not allowed to draw right now', effects);
			return;
		}
		const active = match.activeStroke;
		if (!active || active.id !== strokeId) {
			this.pushError(player.id, 'unknown_stroke', 'No active stroke with that id', effects);
			return;
		}

		const meta = match.strokeMeta.get(strokeId);
		if (!meta) {
			this.failPersistence(match, now, effects);
			return;
		}
		if (
			!this.persistOrAbandon(match, now, effects, () =>
				this.repository.endStroke(match.id, strokeId, now)
			)
		) {
			return;
		}
		meta.updatedAt = now;
		meta.endedAt = now;
		match.updatedAt = now;
		match.activeStroke = null;
		this.revision++;

		if (drawKindForPhase(match.phase) === 'finish') {
			const event: StrokeEvent = { kind: 'end', strokeId };
			this.pushStrokeEvent(match, player.id, event, effects);
		}
	}

	private handleSubmission(
		player: PlayerState,
		kind: SubmissionKind,
		rawText: string,
		now: number,
		effects: Effect[]
	): void {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match) {
			this.pushError(player.id, 'wrong_phase', 'Submissions are not allowed right now', effects);
			return;
		}
		if (
			match.phase === 'round1_reveal' ||
			match.phase === 'round2_reveal' ||
			match.phase === 'complete'
		) {
			this.pushError(player.id, 'late_submission', 'Submission is late', effects);
			return;
		}
		if (match.phase !== 'round1_draw' && match.phase !== 'round2_draw') {
			this.pushError(player.id, 'wrong_phase', 'Submissions are not allowed right now', effects);
			return;
		}
		const expectedRole: RoundRole = kind === 'label' ? 'B' : 'A';
		if (match.roles.get(player.id) !== expectedRole) {
			this.pushError(player.id, 'wrong_role', 'Not allowed to submit that here', effects);
			return;
		}
		const slot = match.round - 1;
		const existing = kind === 'label' ? match.labels[slot] : match.bets[slot];
		if (existing !== null) {
			this.pushError(player.id, 'duplicate_submission', 'Already submitted', effects);
			return;
		}
		const validated = validateSubmission(kind, rawText);
		if (validated === null) {
			this.pushError(player.id, 'invalid_submission', 'Invalid submission', effects);
			return;
		}
		const submission: SubmissionState = {
			playerId: player.id,
			text: validated.text,
			normalized: validated.normalized,
			submittedAt: now
		};
		const ok =
			kind === 'label'
				? this.persistOrAbandon(match, now, effects, () =>
						this.repository.saveLabel({
							matchId: match.id,
							round: match.round,
							category: match.category,
							playerId: player.id,
							text: submission.text,
							normalizedText: submission.normalized,
							submittedAt: submission.submittedAt
						})
					)
				: this.persistOrAbandon(match, now, effects, () =>
						this.repository.saveBet({
							matchId: match.id,
							round: match.round,
							playerId: player.id,
							guess: submission.text,
							normalizedGuess: submission.normalized,
							submittedAt: submission.submittedAt
						})
					);
		if (!ok) return;
		if (kind === 'label') match.labels[slot] = submission;
		else match.bets[slot] = submission;
		match.updatedAt = now;
		this.revision++;
		this.emitMatchSnapshots(match, now, effects);
	}

	private pairQueue(now: number, effects: Effect[]): MatchState[] {
		const created: MatchState[] = [];
		while (this.queue.length >= 2) {
			const firstIndex = randomIndex(this.rng, this.queue.length);
			const firstId = this.queue.splice(firstIndex, 1)[0];
			if (firstId === undefined) break;
			const secondIndex = randomIndex(this.rng, this.queue.length);
			const secondId = this.queue.splice(secondIndex, 1)[0];
			if (secondId === undefined) break;

			const first = this.players.get(firstId);
			const second = this.players.get(secondId);
			if (!first || !second) continue;

			const swapSeats = this.rng() < 0.5;
			const roleAId = swapSeats ? secondId : firstId;
			const roleBId = swapSeats ? firstId : secondId;
			const roleAPlayer = swapSeats ? second : first;
			const roleBPlayer = swapSeats ? first : second;

			roleAPlayer.queued = false;
			roleBPlayer.queued = false;

			const round1Category = this.pickCategory();
			const round2Category = this.pickCategory(round1Category);
			const aliasA = pick(ALIAS_LISTS[0], this.rng);
			const aliasB = pick(ALIAS_LISTS[1], this.rng);
			const deadline = now + this.readyMs;

			const match: MatchState = {
				id: this.newId() as MatchId,
				players: [roleAId, roleBId],
				roles: new Map<PlayerId, RoundRole>([
					[roleAId, 'A'],
					[roleBId, 'B']
				]),
				aliases: new Map<PlayerId, string>([
					[roleAId, aliasA],
					[roleBId, aliasB]
				]),
				phase: 'matched',
				round: 1,
				round1Category,
				round2Category,
				category: round1Category,
				phaseStartedAt: now,
				phaseDeadline: deadline,
				createdAt: now,
				updatedAt: now,
				completedAt: null,
				abandonedAt: null,
				round1ScribblerId: roleAId,
				round1Strokes: [],
				round2Strokes: [],
				roundPointCounts: [0, 0],
				scribbleRevealed: [false, false],
				strokeMeta: new Map(),
				activeStroke: null,
				labels: [null, null],
				bets: [null, null],
				results: [null, null],
				clipId: null,
				abandonedReason: null
			};

			roleAPlayer.matchId = match.id;
			roleAPlayer.alias = aliasA;
			roleBPlayer.matchId = match.id;
			roleBPlayer.alias = aliasB;

			this.matches.set(match.id, match);
			this.revision++;
			const participants: CreateParticipantRecord[] = [
				{
					playerId: roleAId,
					alias: aliasA,
					role: 'A',
					tokenHash: roleAPlayer.tokenHash
				},
				{
					playerId: roleBId,
					alias: aliasB,
					role: 'B',
					tokenHash: roleBPlayer.tokenHash
				}
			];
			const persisted = this.persistedMatch(match);
			if (
				!this.persistOrAbandon(match, now, effects, () =>
					this.repository.createMatch(persisted, participants)
				)
			) {
				continue;
			}
			created.push(match);
		}
		return created;
	}

	private pickCategory(exclude?: string): string {
		const filtered =
			exclude === undefined ? this.categories : this.categories.filter((item) => item !== exclude);
		const choices = filtered.length > 0 ? filtered : this.categories;
		return pick(choices, this.rng);
	}

	private advance(now: number, effects: Effect[]): void {
		for (const match of this.matches.values()) {
			this.advanceMatch(match, now, effects);
		}
	}

	private advanceMatch(match: MatchState, now: number, effects: Effect[]): void {
		while (!isTerminalPhase(match.phase)) {
			if (NEXT_PHASE[match.phase] === undefined) {
				this.failPersistence(match, now, effects);
				return;
			}
			const phaseDue = match.phaseDeadline;
			let graceDue: number | null = null;
			for (const playerId of match.players) {
				const player = this.players.get(playerId);
				if (player && !player.online && player.offlineUntil !== null) {
					graceDue = graceDue === null ? player.offlineUntil : Math.min(graceDue, player.offlineUntil);
				}
			}

			if (phaseDue !== null && phaseDue <= now && (graceDue === null || phaseDue <= graceDue)) {
				if (!this.transitionMatch(match, phaseDue, now, effects)) return;
				this.emitMatchSnapshots(match, now, effects);
				if (isTerminalPhase(match.phase)) return;
				continue;
			}

			if (graceDue !== null && graceDue <= now) {
				if (!this.abandonMatch(match, graceDue, now, effects)) return;
				this.emitMatchSnapshots(match, now, effects);
				return;
			}

			return;
		}
	}

	private transitionMatch(
		match: MatchState,
		startAt: number,
		now: number,
		effects: Effect[]
	): boolean {
		const next = NEXT_PHASE[match.phase];
		if (!next) return true;
		if (match.activeStroke !== null) {
			if (!this.flushActiveStroke(match, startAt, now, effects)) return false;
		}
		match.phase = next;
		if (next === 'round1_draw') match.scribbleRevealed[0] = true;
		if (next === 'round2_draw') match.scribbleRevealed[1] = true;
		match.phaseStartedAt = startAt;
		match.updatedAt = startAt;

		let roles: ParticipantRoleRecord[] | undefined;
		let reveal: {
			slot: 0 | 1;
			result: RoundResultView;
			resolution: PersistedRoundResolution;
		} | null = null;

		if (next === 'round2_scribble') {
			match.round = 2;
			match.category = match.round2Category;
			for (const [playerId, role] of match.roles) {
				match.roles.set(playerId, role === 'A' ? 'B' : 'A');
			}
			roles = this.roleRecords(match);
		}

		if (next === 'round1_reveal' || next === 'round2_reveal') {
			const round: RoundNumber = next === 'round1_reveal' ? 1 : 2;
			reveal = this.buildRoundResolution(match, round, startAt);
		}

		if (next === 'complete') {
			match.phaseDeadline = null;
			match.completedAt = startAt;
		} else {
			match.phaseDeadline = startAt + this.phaseDuration(next);
		}
		match.activeStroke = null;
		this.revision++;

		const persisted = this.persistedMatch(match);
		if (reveal !== null) {
			const currentReveal = reveal;
			if (
				!this.persistOrAbandon(match, now, effects, () =>
					this.repository.resolveRound(currentReveal.resolution, persisted, roles)
				)
			) {
				return false;
			}
			match.results[currentReveal.slot] = currentReveal.result;
			return true;
		}
		if (next === 'complete') {
			let clipId: ClipId | null = null;
			const ok = this.persistOrAbandon(match, now, effects, () => {
				const clip: PersistedClip = {
					id: this.newClipId() as ClipId,
					matchId: match.id,
					payload: buildMatchClip(match, match.round1ScribblerId, {
						scribbleMs: this.scribbleMs,
						drawMs: this.drawMs
					}),
					createdAt: startAt
				};
				this.repository.saveMatch(persisted, roles, clip);
				clipId = clip.id;
			});
			if (!ok) return false;
			match.clipId = clipId!;
			return true;
		}
		return this.persistOrAbandon(match, now, effects, () =>
			this.repository.saveMatch(persisted, roles)
		);
	}

	private abandonMatch(
		match: MatchState,
		at: number,
		now: number,
		effects: Effect[]
	): boolean {
		if (match.activeStroke !== null) {
			if (!this.flushActiveStroke(match, at, now, effects)) return false;
		}
		match.phase = 'abandoned';
		match.abandonedReason = 'disconnect';
		match.abandonedAt = at;
		match.updatedAt = at;
		match.phaseDeadline = null;
		match.activeStroke = null;
		this.revision++;
		const persisted = this.persistedMatch(match);
		return this.persistOrAbandon(match, now, effects, () =>
			this.repository.saveMatch(persisted, this.roleRecords(match))
		);
	}

	private buildRoundResolution(
		match: MatchState,
		round: RoundNumber,
		resolvedAt: number
	): { slot: 0 | 1; result: RoundResultView; resolution: PersistedRoundResolution } {
		const slot = (round - 1) as 0 | 1;
		const label = match.labels[slot];
		const bet = match.bets[slot];
		const outcome = resolveOutcome(label, bet);
		const category = round === 1 ? match.round1Category : match.round2Category;
		const result = toRoundResultView(round, category, label, bet, outcome);
		const betPlayerId =
			bet?.playerId ??
			match.players.find((playerId) => match.roles.get(playerId) === 'A') ??
			match.players[0];
		const resolution: PersistedRoundResolution = {
			matchId: match.id,
			round,
			category,
			labelPlayerId: label?.playerId ?? null,
			labelText: label?.text ?? null,
			labelNormalized: label?.normalized ?? null,
			labelSubmittedAt: label?.submittedAt ?? null,
			betPlayerId,
			outcome,
			resolvedAt
		};
		return { slot, result, resolution };
	}

	private flushActiveStroke(
		match: MatchState,
		at: number,
		now: number,
		effects: Effect[]
	): boolean {
		const active = match.activeStroke;
		if (!active) return true;
		const meta = match.strokeMeta.get(active.id);
		if (!meta) {
			match.activeStroke = null;
			return true;
		}
		const ok = this.persistOrAbandon(match, now, effects, () =>
			this.repository.endStroke(match.id, active.id, at)
		);
		if (ok) {
			meta.updatedAt = at;
			meta.endedAt = at;
			match.updatedAt = at;
			match.activeStroke = null;
		}
		return ok;
	}

	private persistOrAbandon(
		match: MatchState,
		now: number,
		effects: Effect[],
		operation: () => void
	): boolean {
		try {
			operation();
			return true;
		} catch {
			this.failPersistence(match, now, effects);
			return false;
		}
	}

	private failPersistence(match: MatchState, now: number, effects: Effect[]): void {
		match.phase = 'abandoned';
		match.abandonedReason = 'persistence';
		match.abandonedAt = now;
		match.updatedAt = now;
		match.phaseDeadline = null;
		match.completedAt = null;
		match.activeStroke = null;
		this.revision++;
		this.emitMatchSnapshots(match, now, effects);
		for (const playerId of match.players) {
			this.pushError(playerId, 'persistence_failed', 'Could not save game state', effects);
		}
		try {
			this.repository.saveMatch(this.persistedMatch(match), this.roleRecords(match));
		} catch {
			// Best-effort cleanup only; the match is already abandoned in memory.
		}
	}

	private persistedMatch(match: MatchState): PersistedMatch {
		const status: MatchStatus =
			match.phase === 'complete'
				? 'complete'
				: match.phase === 'abandoned'
					? 'abandoned'
					: 'active';
		return {
			id: match.id,
			status,
			phase: match.phase,
			round: match.round,
			round1Category: match.round1Category,
			round2Category: match.round2Category,
			phaseStartedAt: match.phaseStartedAt,
			phaseDeadline: match.phaseDeadline,
			createdAt: match.createdAt,
			updatedAt: match.updatedAt,
			completedAt: match.completedAt,
			abandonedAt: match.abandonedAt,
			abandonedReason: match.abandonedReason,
			round1ScribblerId: match.round1ScribblerId,
			round1ScribbleRevealed: match.scribbleRevealed[0],
			round2ScribbleRevealed: match.scribbleRevealed[1]
		};
	}

	private roleRecords(match: MatchState): ParticipantRoleRecord[] {
		return match.players.map((playerId) => ({
			playerId,
			role: match.roles.get(playerId) ?? 'A'
		}));
	}

	private phaseDuration(phase: GamePhase): number {
		switch (phase) {
			case 'matched':
				return this.readyMs;
			case 'round1_scribble':
			case 'round2_scribble':
				return this.scribbleMs;
			case 'round1_draw':
			case 'round2_draw':
				return this.drawMs;
			case 'round1_reveal':
			case 'round2_reveal':
				return this.revealMs;
			default:
				return 0;
		}
	}

	private stampTime(match: MatchState, now: number): number {
		const duration = this.phaseDuration(match.phase);
		const startedAt = match.phaseStartedAt ?? now;
		const elapsed = Math.floor(now - startedAt);
		if (!Number.isFinite(elapsed)) return 0;
		return Math.min(Math.max(elapsed, 0), duration);
	}

	private drawingMatch(player: PlayerState): MatchState | null {
		if (player.matchId === null) return null;
		const match = this.matches.get(player.matchId);
		if (!match || isTerminalPhase(match.phase)) return null;
		if (!this.canDraw(match, player.id)) return null;
		return match;
	}

	private canDraw(match: MatchState, playerId: PlayerId): boolean {
		const kind = drawKindForPhase(match.phase);
		const role = match.roles.get(playerId);
		if (kind === 'scribble') return role === 'A';
		if (kind === 'finish') return role === 'B';
		return false;
	}

	private snapshotFor(player: PlayerState, now: number): Snapshot {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		const opponent =
			match !== undefined ? this.players.get(opponentOf(match.players, player.id)) : undefined;
		const matchView =
			match !== undefined
				? buildMatchView(
						match,
						player.id,
						this.canDraw(match, player.id),
						opponent?.matchId === match.id && opponent.online
					)
				: null;
		return {
			serverNow: now,
			revision: this.revision,
			self: {
				playerId: player.id,
				alias: player.alias,
				queued: player.queued,
				queueSize: player.queued ? this.queue.length : null
			},
			match: matchView
		};
	}

	private pushSnapshot(playerId: PlayerId, now: number, effects: Effect[]): void {
		const player = this.players.get(playerId);
		if (!player) return;
		effects.push({
			target: playerId,
			message: { type: 'snapshot', snapshot: this.snapshotFor(player, now) }
		});
	}

	private emitMatchSnapshots(match: MatchState, now: number, effects: Effect[]): void {
		for (const playerId of match.players) this.pushSnapshot(playerId, now, effects);
	}

	private emitQueueSnapshots(now: number, effects: Effect[]): void {
		for (const playerId of this.queue) this.pushSnapshot(playerId, now, effects);
	}

	private pushStrokeEvent(
		match: MatchState,
		actorId: PlayerId,
		event: StrokeEvent,
		effects: Effect[]
	): void {
		effects.push({
			target: opponentOf(match.players, actorId),
			message: { type: 'stroke', event }
		});
	}

	private pushError(
		target: PlayerId,
		code: ServerErrorCode,
		message: string,
		effects: Effect[]
	): void {
		effects.push({ target, message: { type: 'error', code, message } });
	}

	private restoreLatestForTokenHash(tokenHash: string, now: number): void {
		let matchId: MatchId | null;
		try {
			matchId = this.repository.findLatestMatchIdByTokenHash(tokenHash);
		} catch {
			return;
		}
		if (matchId === null) return;
		this.applyPersistedMatch(matchId, now, true, tokenHash);
	}

	private restoreMatchState(
		state: PersistedMatchState,
		now: number,
		suppliedTokenHash?: string
	): MatchState {
		const participantA = state.participants.find((participant) => participant.role === 'A');
		const participantB = state.participants.find((participant) => participant.role === 'B');
		if (!participantA || !participantB || participantA.playerId === participantB.playerId) {
			throw new Error('Invalid match participants');
		}
		const active = state.match.status === 'active' && !isTerminalPhase(state.match.phase);
		const owner =
			suppliedTokenHash === undefined
				? null
				: (state.participants.find(
						(participant) => participant.tokenHash === suppliedTokenHash
					) ?? null);
		if (suppliedTokenHash !== undefined && owner === null) {
			throw new Error('Token does not belong to match');
		}

		const existing = this.matches.get(state.match.id);
		if (existing) {
			if (owner) {
				const player = this.restoredPlayerFor(owner, existing.id, now, active);
				this.players.set(player.id, player);
				this.playersByTokenHash.set(owner.tokenHash, owner.playerId);
			}
			return existing;
		}

		const restoredPlayers = (owner ? [owner] : [participantA, participantB]).map((participant) =>
			this.restoredPlayerFor(participant, state.match.id, now, active)
		);
		const players: [PlayerId, PlayerId] = [participantA.playerId, participantB.playerId];

		const round1Strokes: StrokeView[] = [];
		const round2Strokes: StrokeView[] = [];
		const roundPointCounts: [number, number] = [0, 0];
		const strokeMeta = new Map<StrokeId, StrokeMeta>();
		for (const persisted of state.strokes) {
			const stroke = cloneStroke(persisted.stroke);
			if (stroke.round === 1) round1Strokes.push(stroke);
			else round2Strokes.push(stroke);
			roundPointCounts[stroke.round - 1] += stroke.points.length;
			strokeMeta.set(stroke.id, {
				playerId: persisted.playerId,
				startedAt: persisted.startedAt,
				updatedAt: persisted.updatedAt,
				endedAt: persisted.endedAt
			});
		}

		const [round1, round2] = state.rounds;
		if (round1.round !== 1 || round2.round !== 2) {
			throw new Error('Invalid persisted rounds');
		}
		const toResult = (record: PersistedRoundRecord): RoundResultView | null => {
			if (!record.resolution) return null;
			return {
				round: record.round,
				category: record.resolution.category,
				label: record.resolution.labelText,
				guess: record.bet?.guess ?? null,
				outcome: record.resolution.outcome
			};
		};

		const scribbleRevealed: [boolean, boolean] = [
			state.match.round1ScribbleRevealed,
			state.match.round2ScribbleRevealed
		];

		const match: MatchState = {
			id: state.match.id,
			players,
			roles: new Map<PlayerId, RoundRole>([
				[participantA.playerId, 'A'],
				[participantB.playerId, 'B']
			]),
			aliases: new Map<PlayerId, string>([
				[participantA.playerId, participantA.alias],
				[participantB.playerId, participantB.alias]
			]),
			phase: state.match.phase,
			round: state.match.round,
			round1Category: state.match.round1Category,
			round2Category: state.match.round2Category,
			category: state.match.round === 1 ? state.match.round1Category : state.match.round2Category,
			phaseStartedAt: state.match.phaseStartedAt,
			phaseDeadline: state.match.phaseDeadline,
			createdAt: state.match.createdAt,
			updatedAt: state.match.updatedAt,
			completedAt: state.match.completedAt,
			abandonedAt: state.match.abandonedAt,
			round1ScribblerId: state.match.round1ScribblerId,
			round1Strokes,
			round2Strokes,
			roundPointCounts,
			scribbleRevealed,
			strokeMeta,
			activeStroke: null,
			labels: [restoredSubmission(round1.label), restoredSubmission(round2.label)],
			bets: [restoredSubmission(round1.bet), restoredSubmission(round2.bet)],
			results: [toResult(round1), toResult(round2)],
			clipId: state.clipId,
			abandonedReason: state.match.abandonedReason
		};

		for (const player of restoredPlayers) this.players.set(player.id, player);
		if (owner) {
			this.playersByTokenHash.set(owner.tokenHash, owner.playerId);
		} else {
			this.playersByTokenHash.set(participantA.tokenHash, participantA.playerId);
			this.playersByTokenHash.set(participantB.tokenHash, participantB.playerId);
		}
		this.matches.set(match.id, match);
		this.revision++;
		return match;
	}

	private restoredPlayerFor(
		participant: PersistedParticipantRecord,
		matchId: MatchId,
		now: number,
		active: boolean
	): PlayerState {
		const existing = this.players.get(participant.playerId);
		if (existing) {
			if (existing.matchId !== matchId) {
				throw new Error('Player is assigned to another match');
			}
			return existing;
		}
		return {
			id: participant.playerId,
			tokenHash: participant.tokenHash,
			alias: participant.alias,
			queued: false,
			matchId,
			online: false,
			offlineUntil: active ? now + this.reconnectGraceMs : null
		};
	}

	private closeOpenStrokes(state: PersistedMatchState): void {
		for (const persisted of state.strokes) {
			if (persisted.endedAt !== null) continue;
			this.repository.endStroke(persisted.matchId, persisted.stroke.id, persisted.updatedAt);
			persisted.endedAt = persisted.updatedAt;
		}
	}

	private abandonedMatch(
		match: PersistedMatch,
		now: number,
		reason: AbandonedReason
	): PersistedMatch {
		return {
			...match,
			status: 'abandoned',
			phase: 'abandoned',
			phaseDeadline: null,
			completedAt: null,
			abandonedAt: now,
			abandonedReason: reason,
			updatedAt: now
		};
	}

	private persistAbandonedState(
		state: PersistedMatchState,
		now: number,
		reason: AbandonedReason
	): void {
		this.repository.saveMatch(this.abandonedMatch(state.match, now, reason));
	}

	private removeFromQueue(playerId: PlayerId): boolean {
		const index = this.queue.indexOf(playerId);
		if (index === -1) return false;
		this.queue.splice(index, 1);
		return true;
	}

	private maybeDeleteMatch(matchId: MatchId): void {
		const match = this.matches.get(matchId);
		if (!match) return;
		const referenced = match.players.some(
			(playerId) => this.players.get(playerId)?.matchId === matchId
		);
		if (!referenced && isTerminalPhase(match.phase)) this.matches.delete(matchId);
	}
}
