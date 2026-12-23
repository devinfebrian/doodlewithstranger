import { createHash } from 'node:crypto';
import {
	GAME_PHASES,
	MAX_BATCH_POINTS,
	MAX_CHAT_LENGTH,
	MAX_GUESS_LENGTH,
	MAX_POINTS_PER_ROUND,
	MAX_POINTS_PER_STROKE,
	MAX_STROKES_PER_ROUND,
	drawKindForPhase,
	type ClientMessage,
	type GamePhase,
	type MatchId,
	type PlayerId,
	type ReconnectToken,
	type RoomId,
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
import { normalizeAnswer } from '../src/lib/normalize';
import type {
	AbandonedReason,
	CreateParticipantRecord,
	MatchCommand,
	MatchOrigin,
	MatchStatus,
	MatchStore,
	ParticipantRoleRecord,
	PersistedMatch,
	PersistedMatchState,
	PersistedParticipantRecord,
	PersistedRoundRecord,
	PersistedRoundResult
} from './repository';
import {
	type ChatEntry,
	type GuessEntry,
	type MatchState,
	type StrokeMeta,
	clonePoint,
	cloneStroke,
	opponentOf,
	roundStrokes
} from './match-state';
import { PROMPT_BANK } from './prompts';
import { buildMatchView } from './views';

export interface EngineOptions {
	readyMs?: number;
	drawMs?: number;
	reconnectGraceMs?: number;
	categories?: readonly string[];
	prompts?: Record<string, readonly string[]>;
	rng?: () => number;
	newId?: () => string;
	newRoomId?: () => string;
	newToken?: () => string;
	repository: MatchStore;
}

export type Effect = { target: PlayerId; message: ServerMessage };
export type GameCommand = Exclude<ClientMessage, { type: 'hello' } | { type: 'ping' }>;

const GUESS_MIN_INTERVAL_MS = 500;
const CHAT_MIN_INTERVAL_MS = 1000;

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
	matched: 'round1_draw',
	round1_draw: 'round1_reveal',
	round2_draw: 'complete'
};

export type PersistedMatchVerdict = 'restore' | 'abandon-disconnect' | 'abandon-persistence';

export function classifyPersistedMatch(
	state: PersistedMatchState,
	now: number
): PersistedMatchVerdict {
	if (!GAME_PHASES.includes(state.match.phase)) return 'abandon-persistence';
	if (state.match.status === 'complete') {
		return state.match.phase === 'complete' ? 'restore' : 'abandon-persistence';
	}
	if (state.match.status === 'abandoned') {
		return state.match.phase === 'abandoned' ? 'restore' : 'abandon-persistence';
	}
	if (state.match.phase === 'round1_reveal' || state.match.phase === 'complete') {
		return 'abandon-persistence';
	}
	if (NEXT_PHASE[state.match.phase] === undefined) return 'abandon-persistence';
	if (state.participants.length !== 2) return 'abandon-persistence';
	const [first, second] = state.participants;
	if (first.playerId === second.playerId) return 'abandon-persistence';
	if (first.role === second.role) return 'abandon-persistence';
	if (state.match.phaseDeadline === null) return 'abandon-persistence';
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
	inviteRoomId: RoomId | null;
}

interface InviteRoom {
	id: RoomId;
	inviterId: PlayerId;
}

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

function validateGuessText(raw: string): { text: string; normalized: string } | null {
	const text = raw.trim();
	if (text.length < 1 || text.length > MAX_GUESS_LENGTH) return null;
	const normalized = normalizeAnswer(text);
	if (normalized.length === 0) return null;
	return { text, normalized };
}

function validateChatText(raw: string): string | null {
	const text = raw.trim();
	if (text.length < 1 || text.length > MAX_CHAT_LENGTH) return null;
	return text;
}

export class GameEngine {
	private readonly readyMs: number;
	private readonly drawMs: number;
	private readonly reconnectGraceMs: number;
	private readonly categories: readonly string[];
	private readonly promptBank: Record<string, readonly string[]>;
	private readonly rng: () => number;
	private readonly newId: () => string;
	private readonly newRoomId: () => string;
	private readonly newToken: () => string;
	private readonly repository: MatchStore;

	private readonly players = new Map<PlayerId, PlayerState>();
	private readonly playersByTokenHash = new Map<string, PlayerId>();
	private readonly matches = new Map<MatchId, MatchState>();
	private readonly rooms = new Map<RoomId, InviteRoom>();
	private readonly queue: PlayerId[] = [];
	private revision = 0;

	constructor(options: EngineOptions) {
		this.readyMs = options.readyMs ?? 3000;
		this.drawMs = options.drawMs ?? 60000;
		this.reconnectGraceMs = options.reconnectGraceMs ?? 15000;
		this.promptBank = options.prompts ?? PROMPT_BANK;
		const bankCategories = Object.keys(this.promptBank);
		const filtered = options.categories?.filter((category) => bankCategories.includes(category)) ?? [];
		this.categories = filtered.length > 0 ? filtered : bankCategories;
		this.rng = options.rng ?? Math.random;
		this.newId = options.newId ?? (() => globalThis.crypto.randomUUID());
		this.newRoomId = options.newRoomId ?? (() => globalThis.crypto.randomUUID());
		this.newToken = options.newToken ?? (() => globalThis.crypto.randomUUID());
		this.repository = options.repository;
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
				if (match) {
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
			offlineUntil: null,
			inviteRoomId: null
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

		if (player.inviteRoomId !== null) {
			this.deleteRoom(player.inviteRoomId);
			player.inviteRoomId = null;
			player.online = false;
			this.revision++;
			return effects;
		}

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
			case 'room_create':
				this.handleRoomCreate(player, now, effects);
				return effects;
			case 'room_leave':
				this.handleRoomLeave(player, now, effects);
				return effects;
			case 'room_join':
				this.handleRoomJoin(player, command.roomId, now, effects);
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
			case 'guess_submit':
				this.handleGuess(player, command.guess, now, effects);
				return effects;
			case 'chat_send':
				this.handleChat(player, command.text, now, effects);
				return effects;
			case 'next_ready':
				this.handleNextReady(player, now, effects);
				return effects;
			case 'rematch_ready':
				this.handleRematchReady(player, now, effects);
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
		const loaded = this.repository.loadMatch(id);
		if (loaded.kind === 'missing') return;
		let state: PersistedMatchState;
		if (loaded.kind === 'corrupt') {
			try {
				this.repository.commit({ type: 'abandon-match', matchId: id, at: now, reason: 'persistence' });
			} catch {
			}
			if (!restoreDeadIntoMemory || tokenHash === undefined) return;
			const identity = loaded.identity;
			if (!identity) return;
			state = {
				match: this.abandonedMatch(identity.match, now, 'persistence'),
				participants: identity.participants,
				strokes: [],
				rounds: [
					{
						round: 1,
						category: identity.match.round1Category,
						prompt: identity.match.round1Prompt,
						result: null
					},
					{
						round: 2,
						category: identity.match.round2Category,
						prompt: identity.match.round2Prompt,
						result: null
					}
				]
			};
			try {
				this.restoreMatchState(state, now, tokenHash);
			} catch {
			}
			return;
		}
		state = loaded.state;
		const verdict = classifyPersistedMatch(state, now);
		if (verdict === 'abandon-persistence') {
			try {
				this.repository.commit({ type: 'abandon-match', matchId: id, at: now, reason: 'persistence' });
			} catch {
			}
			if (!restoreDeadIntoMemory) return;
			state = { ...state, match: this.abandonedMatch(state.match, now, 'persistence') };
		} else if (verdict === 'abandon-disconnect') {
			try {
				this.closeOpenStrokes(state);
			} catch {
			}
			try {
				this.persistAbandonedState(state, now, 'disconnect');
			} catch {
			}
			if (!restoreDeadIntoMemory) return;
			state = { ...state, match: this.abandonedMatch(state.match, now, 'disconnect') };
		} else {
			try {
				this.closeOpenStrokes(state);
			} catch {
			}
		}
		try {
			this.restoreMatchState(state, now, tokenHash);
		} catch {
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

	private leaveTerminalMatch(player: PlayerState, now: number, effects: Effect[]): void {
		if (player.matchId === null) return;
		const oldMatch = this.matches.get(player.matchId);
		const oldMatchId = player.matchId;
		player.matchId = null;
		if (oldMatch && isTerminalPhase(oldMatch.phase)) {
			const opponentId = opponentOf(oldMatch.players, player.id);
			this.pushSnapshot(opponentId, now, effects);
		}
		this.maybeDeleteMatch(oldMatchId);
	}

	private handleQueueJoin(player: PlayerState, now: number, effects: Effect[]): void {
		if (player.queued) return;

		if (player.inviteRoomId !== null) {
			this.deleteRoom(player.inviteRoomId);
			player.inviteRoomId = null;
		}

		if (player.matchId !== null) {
			const existing = this.matches.get(player.matchId);
			if (existing && !isTerminalPhase(existing.phase)) {
				const opponentId = opponentOf(existing.players, player.id);
				const opponent = this.players.get(opponentId);
				const canLeaveReveal =
					existing.phase === 'round1_reveal' && (!opponent || !opponent.online);
				if (!canLeaveReveal) {
					this.pushError(player.id, 'already_in_match', 'Already in a match', effects);
					return;
				}
				if (!this.abandonMatch(existing, now, now, effects)) return;
				this.emitMatchSnapshots(existing, now, effects);
			}
			this.leaveTerminalMatch(player, now, effects);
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

	private handleRoomCreate(player: PlayerState, now: number, effects: Effect[]): void {
		if (player.inviteRoomId !== null) {
			this.pushSnapshot(player.id, now, effects);
			return;
		}
		if (player.queued) {
			this.removeFromQueue(player.id);
			player.queued = false;
		}
		if (player.matchId !== null) {
			const existing = this.matches.get(player.matchId);
			if (existing && !isTerminalPhase(existing.phase)) {
				this.pushError(player.id, 'already_in_match', 'Already in a match', effects);
				return;
			}
			this.leaveTerminalMatch(player, now, effects);
		}
		let roomId = this.newRoomId() as RoomId;
		for (let attempt = 0; attempt < 5 && this.rooms.has(roomId); attempt += 1) {
			roomId = this.newRoomId() as RoomId;
		}
		this.rooms.set(roomId, { id: roomId, inviterId: player.id });
		player.inviteRoomId = roomId;
		player.alias = null;
		player.offlineUntil = null;
		this.revision++;
		this.pushSnapshot(player.id, now, effects);
		this.emitQueueSnapshots(now, effects);
	}

	private handleRoomLeave(player: PlayerState, now: number, effects: Effect[]): void {
		if (player.inviteRoomId !== null) {
			this.deleteRoom(player.inviteRoomId);
			player.inviteRoomId = null;
			this.revision++;
		}
		this.pushSnapshot(player.id, now, effects);
	}

	private handleRoomJoin(
		player: PlayerState,
		roomId: RoomId,
		now: number,
		effects: Effect[]
	): void {
		const room = this.rooms.get(roomId);
		const inviter = room !== undefined ? this.players.get(room.inviterId) : undefined;
		if (!room || !inviter || !inviter.online || inviter.id === player.id) {
			this.pushError(player.id, 'room_unavailable', 'Room unavailable', effects);
			return;
		}
		if (player.matchId !== null) {
			const existing = this.matches.get(player.matchId);
			if (existing && !isTerminalPhase(existing.phase)) {
				this.pushError(player.id, 'already_in_match', 'Already in a match', effects);
				return;
			}
			this.leaveTerminalMatch(player, now, effects);
		}
		if (player.queued) {
			this.removeFromQueue(player.id);
			player.queued = false;
		}
		if (player.inviteRoomId !== null) {
			this.deleteRoom(player.inviteRoomId);
			player.inviteRoomId = null;
		}
		this.deleteRoom(roomId);
		inviter.inviteRoomId = null;
		player.inviteRoomId = null;

		const created = this.createMatchForPlayers(
			inviter,
			player,
			now,
			effects,
			[],
			false,
			'invite'
		);
		if (created) {
			this.emitMatchSnapshots(created, now, effects);
		}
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
			!this.persistOrAbandon(match, now, effects, {
				type: 'stroke-start',
				stroke: {
					matchId: match.id,
					strokeId,
					round: match.round,
					kind,
					playerId: player.id,
					firstPoint: clonePoint(point),
					startedAt: meta.startedAt,
					updatedAt: meta.updatedAt
				}
			})
		) {
			return;
		}
		strokes.push(stroke);
		match.roundPointCounts[match.round - 1]++;
		match.strokeMeta.set(strokeId, meta);
		match.activeStroke = stroke;
		this.revision++;

		const event: StrokeEvent = {
			kind: 'start',
			strokeId,
			round: match.round,
			drawKind: kind,
			point: clonePoint(point)
		};
		this.pushStrokeEvent(match, player.id, event, effects);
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
			!this.persistOrAbandon(match, now, effects, {
				type: 'stroke-points',
				matchId: match.id,
				strokeId: active.id,
				points,
				updatedAt: now
			})
		) {
			return;
		}
		active.points.push(...points);
		match.roundPointCounts[match.round - 1] += points.length;
		meta.updatedAt = now;
		match.updatedAt = now;
		this.revision++;

		const event: StrokeEvent = {
			kind: 'append',
			strokeId: active.id,
			points: points.map(clonePoint)
		};
		this.pushStrokeEvent(match, player.id, event, effects);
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
			!this.persistOrAbandon(match, now, effects, {
				type: 'stroke-end',
				matchId: match.id,
				strokeId,
				endedAt: now
			})
		) {
			return;
		}
		meta.updatedAt = now;
		meta.endedAt = now;
		match.updatedAt = now;
		match.activeStroke = null;
		this.revision++;

		const event: StrokeEvent = { kind: 'end', strokeId };
		this.pushStrokeEvent(match, player.id, event, effects);
	}

	private handleGuess(
		player: PlayerState,
		rawGuess: string,
		now: number,
		effects: Effect[]
	): void {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match || (match.phase !== 'round1_draw' && match.phase !== 'round2_draw')) {
			this.pushError(player.id, 'wrong_phase', 'Guesses are not allowed right now', effects);
			return;
		}
		if (match.roles.get(player.id) !== 'B') {
			this.pushError(player.id, 'wrong_role', 'Only the guesser can guess', effects);
			return;
		}
		const validated = validateGuessText(rawGuess);
		if (validated === null) {
			this.pushError(player.id, 'invalid_guess', 'Invalid guess', effects);
			return;
		}
		const lastAt = match.lastGuessAt.get(player.id);
		if (lastAt !== undefined && now - lastAt < GUESS_MIN_INTERVAL_MS) {
			this.pushError(player.id, 'rate_limited', 'Guess too fast', effects);
			return;
		}
		const slot = match.round - 1;
		const correct = validated.normalized === normalizeAnswer(match.prompt);
		const entry: GuessEntry = {
			playerId: player.id,
			text: validated.text,
			normalized: validated.normalized,
			at: now,
			correct
		};
		match.guesses[slot].push(entry);
		match.lastGuessAt.set(player.id, now);
		match.updatedAt = now;
		this.revision++;

		if (correct) {
			if (match.activeStroke !== null) {
				if (!this.flushActiveStroke(match, now, now, effects)) return;
			}
			if (!this.transitionMatch(match, now, now, effects, true)) return;
		}
		this.emitMatchSnapshots(match, now, effects);
	}

	private handleChat(player: PlayerState, rawText: string, now: number, effects: Effect[]): void {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match || (match.phase !== 'round1_reveal' && match.phase !== 'complete')) {
			this.pushError(player.id, 'wrong_phase', 'Chat is closed right now', effects);
			return;
		}
		const text = validateChatText(rawText);
		if (text === null) {
			this.pushError(player.id, 'invalid_chat', 'Invalid message', effects);
			return;
		}
		const lastAt = match.lastChatAt.get(player.id);
		if (lastAt !== undefined && now - lastAt < CHAT_MIN_INTERVAL_MS) {
			this.pushError(player.id, 'rate_limited', 'Slow down', effects);
			return;
		}
		const entry: ChatEntry = { playerId: player.id, text, at: now };
		match.chat.push(entry);
		if (match.chat.length > 100) match.chat.shift();
		match.lastChatAt.set(player.id, now);
		match.updatedAt = now;
		this.revision++;
		this.emitMatchSnapshots(match, now, effects);
	}

	private handleNextReady(player: PlayerState, now: number, effects: Effect[]): void {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match || match.phase !== 'round1_reveal') {
			this.pushError(player.id, 'wrong_phase', 'Not waiting for the next round', effects);
			return;
		}
		match.nextReady.add(player.id);
		this.revision++;
		if (match.nextReady.size >= 2) {
			this.startRound2(match, now, effects);
			return;
		}
		this.emitMatchSnapshots(match, now, effects);
	}

	private handleRematchReady(player: PlayerState, now: number, effects: Effect[]): void {
		const match = player.matchId !== null ? this.matches.get(player.matchId) : undefined;
		if (!match || match.phase !== 'complete') {
			this.pushError(player.id, 'wrong_phase', 'Rematch is not available', effects);
			return;
		}
		const opponentId = opponentOf(match.players, player.id);
		const opponent = this.players.get(opponentId);
		if (!opponent || opponent.matchId !== match.id) {
			this.pushError(player.id, 'not_ready', 'Opponent left', effects);
			return;
		}
		match.rematchReady.add(player.id);
		this.revision++;
		if (match.rematchReady.size >= 2) {
			this.createRematch(match, now, effects);
			return;
		}
		this.emitMatchSnapshots(match, now, effects);
	}

	private startRound2(match: MatchState, now: number, effects: Effect[]): void {
		for (const [playerId, role] of match.roles) {
			match.roles.set(playerId, role === 'A' ? 'B' : 'A');
		}
		match.phase = 'round2_draw';
		match.round = 2;
		match.category = match.round2Category;
		match.prompt = match.round2Prompt;
		match.phaseStartedAt = now;
		match.phaseDeadline = now + this.drawMs;
		match.updatedAt = now;
		match.chat = [];
		match.nextReady.clear();
		match.rematchReady.clear();
		match.lastChatAt.clear();
		match.lastGuessAt.clear();
		this.revision++;
		if (
			!this.persistOrAbandon(match, now, effects, {
				type: 'save-match',
				match: this.persistedMatch(match),
				roles: this.roleRecords(match)
			})
		) {
			return;
		}
		this.emitMatchSnapshots(match, now, effects);
	}

	private createRematch(oldMatch: MatchState, now: number, effects: Effect[]): void {
		const first = this.players.get(oldMatch.players[0]);
		const second = this.players.get(oldMatch.players[1]);
		if (!first || !second) return;
		const oldId = oldMatch.id;
		const created = this.createMatchForPlayers(
			first,
			second,
			now,
			effects,
			[oldMatch.round1Prompt, oldMatch.round2Prompt],
			true,
			'rematch'
		);
		this.maybeDeleteMatch(oldId);
		if (created) this.emitMatchSnapshots(created, now, effects);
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

			const match = this.createMatchForPlayers(first, second, now, effects, [], false, 'queue');
			if (match) created.push(match);
		}
		return created;
	}

	private createMatchForPlayers(
		first: PlayerState,
		second: PlayerState,
		now: number,
		effects: Effect[],
		excludePrompts: readonly string[],
		keepAliases: boolean,
		origin: MatchOrigin
	): MatchState | null {
		const swapSeats = this.rng() < 0.5;
		const roleAId = swapSeats ? second.id : first.id;
		const roleBId = swapSeats ? first.id : second.id;
		const roleAPlayer = swapSeats ? second : first;
		const roleBPlayer = swapSeats ? first : second;

		roleAPlayer.queued = false;
		roleBPlayer.queued = false;
		roleAPlayer.inviteRoomId = null;
		roleBPlayer.inviteRoomId = null;

		const { category: round1Category, prompt: round1Prompt } =
			this.pickPromptPair(excludePrompts);
		const { category: round2Category, prompt: round2Prompt } = this.pickPromptPair([
			...excludePrompts,
			round1Prompt,
			round1Category
		]);
		const aliasA =
			keepAliases && roleAPlayer.alias !== null ? roleAPlayer.alias : pick(ALIAS_LISTS[0], this.rng);
		const aliasB =
			keepAliases && roleBPlayer.alias !== null ? roleBPlayer.alias : pick(ALIAS_LISTS[1], this.rng);
		const deadline = now + this.readyMs;

		const match: MatchState = {
			id: this.newId() as MatchId,
			origin,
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
			round1Prompt,
			round2Prompt,
			category: round1Category,
			prompt: round1Prompt,
			phaseStartedAt: now,
			phaseDeadline: deadline,
			createdAt: now,
			updatedAt: now,
			completedAt: null,
			abandonedAt: null,
			abandonedReason: null,
			round1Strokes: [],
			round2Strokes: [],
			roundPointCounts: [0, 0],
			strokeMeta: new Map(),
			activeStroke: null,
			guesses: [[], []],
			results: [null, null],
			chat: [],
			nextReady: new Set(),
			rematchReady: new Set(),
			lastGuessAt: new Map(),
			lastChatAt: new Map()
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
		if (
			!this.persistOrAbandon(match, now, effects, {
				type: 'create-match',
				match: this.persistedMatch(match),
				participants
			})
		) {
			return null;
		}
		return match;
	}

	private pickPromptPair(exclude: readonly string[]): { category: string; prompt: string } {
		const excluded = new Set(exclude.map((value) => normalizeAnswer(value)));
		const categories = this.categories.length > 0 ? this.categories : Object.keys(this.promptBank);
		const usable = categories.filter((category) => {
			if (excluded.has(normalizeAnswer(category))) return false;
			const prompts = this.promptBank[category] ?? [];
			return prompts.some((prompt) => !excluded.has(normalizeAnswer(prompt)));
		});
		const pool = usable.length > 0 ? usable : categories;
		const category = pick(pool, this.rng);
		const prompts = (this.promptBank[category] ?? []).filter(
			(prompt) => !excluded.has(normalizeAnswer(prompt))
		);
		const prompt = prompts.length > 0 ? pick(prompts, this.rng) : pick(this.promptBank[category], this.rng);
		return { category, prompt };
	}

	private advance(now: number, effects: Effect[]): void {
		for (const match of this.matches.values()) {
			this.advanceMatch(match, now, effects);
		}
	}

	private advanceMatch(match: MatchState, now: number, effects: Effect[]): void {
		while (!isTerminalPhase(match.phase)) {
			const phaseDue = match.phaseDeadline;
			let graceDue: number | null = null;
			for (const playerId of match.players) {
				const player = this.players.get(playerId);
				if (player && !player.online && player.offlineUntil !== null) {
					graceDue = graceDue === null ? player.offlineUntil : Math.min(graceDue, player.offlineUntil);
				}
			}

			if (phaseDue !== null && phaseDue <= now && (graceDue === null || phaseDue <= graceDue)) {
				if (!this.transitionMatch(match, phaseDue, now, effects, false)) return;
				this.emitMatchSnapshots(match, now, effects);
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
		effects: Effect[],
		guessed: boolean
	): boolean {
		const next = NEXT_PHASE[match.phase];
		if (!next) return true;
		if (match.activeStroke !== null) {
			if (!this.flushActiveStroke(match, startAt, now, effects)) return false;
		}
		match.phase = next;
		match.updatedAt = startAt;

		if (next === 'round1_draw') {
			match.phaseStartedAt = startAt;
			match.phaseDeadline = startAt + this.drawMs;
			match.category = match.round1Category;
			match.prompt = match.round1Prompt;
			match.round = 1;
			this.revision++;
			return this.persistOrAbandon(match, now, effects, {
				type: 'save-match',
				match: this.persistedMatch(match)
			});
		}

		const round: RoundNumber = next === 'round1_reveal' ? 1 : 2;
		const slot = (round - 1) as 0 | 1;
		const result = this.buildRoundResult(match, round, startAt, guessed);
		match.phaseStartedAt = startAt;
		match.results[slot] = result;
		match.phaseDeadline = null;
		if (next === 'complete') {
			match.completedAt = startAt;
			match.round = 2;
		}
		this.revision++;
		const resolution: PersistedRoundResult = {
			matchId: match.id,
			round,
			category: result.category,
			prompt: result.prompt,
			guessed: result.guessed,
			timeMs: result.timeMs,
			attempts: result.attempts,
			resolvedAt: startAt
		};
		return this.persistOrAbandon(match, now, effects, {
			type: 'resolve-round',
			resolution,
			match: this.persistedMatch(match)
		});
	}

	private buildRoundResult(
		match: MatchState,
		round: RoundNumber,
		at: number,
		guessed: boolean
	): RoundResultView {
		const slot = round - 1;
		const startedAt = match.phaseStartedAt ?? at;
		const elapsed = Math.floor(at - startedAt);
		const capped = Number.isFinite(elapsed) ? Math.min(Math.max(elapsed, 0), this.drawMs) : 0;
		return {
			round,
			category: match.category,
			prompt: match.prompt,
			guessed,
			timeMs: guessed ? capped : this.drawMs,
			attempts: match.guesses[slot].length
		};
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
		return this.persistOrAbandon(match, now, effects, {
			type: 'save-match',
			match: persisted,
			roles: this.roleRecords(match)
		});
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
		const ok = this.persistOrAbandon(match, now, effects, {
			type: 'stroke-end',
			matchId: match.id,
			strokeId: active.id,
			endedAt: at
		});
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
		command: MatchCommand
	): boolean {
		try {
			this.repository.commit(command);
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
			this.repository.commit({
				type: 'save-match',
				match: this.persistedMatch(match),
				roles: this.roleRecords(match)
			});
		} catch {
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
			origin: match.origin,
			phase: match.phase,
			round: match.round,
			round1Category: match.round1Category,
			round2Category: match.round2Category,
			round1Prompt: match.round1Prompt,
			round2Prompt: match.round2Prompt,
			phaseStartedAt: match.phaseStartedAt,
			phaseDeadline: match.phaseDeadline,
			createdAt: match.createdAt,
			updatedAt: match.updatedAt,
			completedAt: match.completedAt,
			abandonedAt: match.abandonedAt,
			abandonedReason: match.abandonedReason
		};
	}

	private roleRecords(match: MatchState): ParticipantRoleRecord[] {
		return match.players.map((playerId) => ({
			playerId,
			role: match.roles.get(playerId) ?? 'A'
		}));
	}

	private stampTime(match: MatchState, now: number): number {
		const startedAt = match.phaseStartedAt ?? now;
		const elapsed = Math.floor(now - startedAt);
		if (!Number.isFinite(elapsed)) return 0;
		return Math.min(Math.max(elapsed, 0), this.drawMs);
	}

	private drawingMatch(player: PlayerState): MatchState | null {
		if (player.matchId === null) return null;
		const match = this.matches.get(player.matchId);
		if (!match || isTerminalPhase(match.phase)) return null;
		if (drawKindForPhase(match.phase) !== 'draw') return null;
		if (!this.canDraw(match, player.id)) return null;
		return match;
	}

	private canDraw(match: MatchState, playerId: PlayerId): boolean {
		if (drawKindForPhase(match.phase) !== 'draw') return false;
		return match.roles.get(playerId) === 'A';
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
						opponent !== undefined && opponent.matchId === match.id && opponent.online
					)
				: null;
		return {
			serverNow: now,
			revision: this.revision,
			self: {
				playerId: player.id,
				alias: player.alias,
				queued: player.queued,
				queueSize: player.queued ? this.queue.length : null,
				inviteRoomId: player.inviteRoomId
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
			if (!record.result) return null;
			return {
				round: record.round,
				category: record.result.category,
				prompt: record.result.prompt,
				guessed: record.result.guessed,
				timeMs: record.result.timeMs,
				attempts: record.result.attempts
			};
		};

		const round = state.match.round;
		const match: MatchState = {
			id: state.match.id,
			origin: state.match.origin,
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
			round,
			round1Category: state.match.round1Category,
			round2Category: state.match.round2Category,
			round1Prompt: state.match.round1Prompt,
			round2Prompt: state.match.round2Prompt,
			category: round === 1 ? state.match.round1Category : state.match.round2Category,
			prompt: round === 1 ? state.match.round1Prompt : state.match.round2Prompt,
			phaseStartedAt: state.match.phaseStartedAt,
			phaseDeadline: state.match.phaseDeadline,
			createdAt: state.match.createdAt,
			updatedAt: state.match.updatedAt,
			completedAt: state.match.completedAt,
			abandonedAt: state.match.abandonedAt,
			abandonedReason: state.match.abandonedReason,
			round1Strokes,
			round2Strokes,
			roundPointCounts,
			strokeMeta,
			activeStroke: null,
			guesses: [[], []],
			results: [toResult(round1), toResult(round2)],
			chat: [],
			nextReady: new Set(),
			rematchReady: new Set(),
			lastGuessAt: new Map(),
			lastChatAt: new Map()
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
			offlineUntil: active ? now + this.reconnectGraceMs : null,
			inviteRoomId: null
		};
	}

	private closeOpenStrokes(state: PersistedMatchState): void {
		for (const persisted of state.strokes) {
			if (persisted.endedAt !== null) continue;
			this.repository.commit({
				type: 'stroke-end',
				matchId: persisted.matchId,
				strokeId: persisted.stroke.id,
				endedAt: persisted.updatedAt
			});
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
		this.repository.commit({
			type: 'save-match',
			match: this.abandonedMatch(state.match, now, reason)
		});
	}

	private removeFromQueue(playerId: PlayerId): boolean {
		const index = this.queue.indexOf(playerId);
		if (index === -1) return false;
		this.queue.splice(index, 1);
		return true;
	}

	private deleteRoom(roomId: RoomId): void {
		this.rooms.delete(roomId);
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
