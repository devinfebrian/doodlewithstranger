import type {
	ClipId,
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
import type { AbandonedReason } from './repository';
import type { SubmissionState } from './submissions';

export interface StrokeMeta {
	playerId: PlayerId;
	startedAt: number;
	updatedAt: number;
	endedAt: number | null;
}

export interface MatchState {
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
