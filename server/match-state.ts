import type {
	GamePhase,
	MatchId,
	PlayerId,
	RoundNumber,
	RoundResultView,
	RoundRole,
	StrokeId,
	StrokePoint,
	StrokeView
} from '../src/lib/protocol';
import type { AbandonedReason, MatchOrigin } from './repository';

export interface StrokeMeta {
	playerId: PlayerId;
	startedAt: number;
	updatedAt: number;
	endedAt: number | null;
}

export interface GuessEntry {
	playerId: PlayerId;
	text: string;
	normalized: string;
	at: number;
	correct: boolean;
}

export interface ChatEntry {
	playerId: PlayerId;
	text: string;
	at: number;
}

export interface MatchState {
	id: MatchId;
	origin: MatchOrigin;
	players: [PlayerId, PlayerId];
	roles: Map<PlayerId, RoundRole>;
	aliases: Map<PlayerId, string>;
	phase: GamePhase;
	round: RoundNumber;
	round1Category: string;
	round2Category: string;
	round1Prompt: string;
	round2Prompt: string;
	category: string;
	prompt: string;
	phaseStartedAt: number | null;
	phaseDeadline: number | null;
	createdAt: number;
	updatedAt: number;
	completedAt: number | null;
	abandonedAt: number | null;
	abandonedReason: AbandonedReason | null;
	round1Strokes: StrokeView[];
	round2Strokes: StrokeView[];
	roundPointCounts: [number, number];
	strokeMeta: Map<StrokeId, StrokeMeta>;
	activeStroke: StrokeView | null;
	guesses: [GuessEntry[], GuessEntry[]];
	results: [RoundResultView | null, RoundResultView | null];
	chat: ChatEntry[];
	nextReady: Set<PlayerId>;
	rematchReady: Set<PlayerId>;
	lastGuessAt: Map<PlayerId, number>;
	lastChatAt: Map<PlayerId, number>;
}

export function clonePoint(point: StrokePoint): StrokePoint {
	return { x: point.x, y: point.y, t: point.t };
}

export function cloneStroke(stroke: StrokeView): StrokeView {
	return {
		id: stroke.id,
		round: stroke.round,
		kind: stroke.kind,
		points: stroke.points.map(clonePoint)
	};
}

export function opponentOf(
	players: readonly [PlayerId, PlayerId],
	playerId: PlayerId
): PlayerId {
	return players[0] === playerId ? players[1] : players[0];
}

export function roundStrokes(
	match: Pick<MatchState, 'round' | 'round1Strokes' | 'round2Strokes'>
): StrokeView[] {
	return match.round === 1 ? match.round1Strokes : match.round2Strokes;
}
