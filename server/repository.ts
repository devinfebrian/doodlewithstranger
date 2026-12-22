import type { ClipPayload } from '../src/lib/clip';
import type {
	ClipId,
	DrawKind,
	GamePhase,
	MatchId,
	PlayerId,
	RoundNumber,
	RoundOutcome,
	RoundRole,
	StrokeId,
	StrokePoint,
	StrokeView
} from '../src/lib/protocol';

export type MatchStatus = 'active' | 'complete' | 'abandoned';
export type AbandonedReason = 'disconnect' | 'persistence';

export interface PersistedMatch {
	id: MatchId;
	status: MatchStatus;
	phase: GamePhase;
	round: RoundNumber;
	round1Category: string;
	round2Category: string;
	phaseStartedAt: number | null;
	phaseDeadline: number | null;
	createdAt: number;
	updatedAt: number;
	completedAt: number | null;
	abandonedAt: number | null;
	abandonedReason: AbandonedReason | null;
	round1ScribblerId: PlayerId;
	round1ScribbleRevealed: boolean;
	round2ScribbleRevealed: boolean;
}

export interface CreateParticipantRecord {
	playerId: PlayerId;
	alias: string;
	role: RoundRole;
	tokenHash: string;
}

export interface ParticipantRoleRecord {
	playerId: PlayerId;
	role: RoundRole;
}

export interface PersistedStroke {
	matchId: MatchId;
	stroke: StrokeView;
	playerId: PlayerId;
	startedAt: number;
	updatedAt: number;
	endedAt: number | null;
}

export interface NewStroke {
	matchId: MatchId;
	strokeId: StrokeId;
	round: RoundNumber;
	kind: DrawKind;
	playerId: PlayerId;
	firstPoint: StrokePoint;
	startedAt: number;
	updatedAt: number;
}

export interface PersistedLabel {
	matchId: MatchId;
	round: RoundNumber;
	category: string;
	playerId: PlayerId;
	text: string;
	normalizedText: string;
	submittedAt: number;
}

export interface PersistedBet {
	matchId: MatchId;
	round: RoundNumber;
	playerId: PlayerId;
	guess: string;
	normalizedGuess: string;
	submittedAt: number;
}

export interface PersistedRoundResolution {
	matchId: MatchId;
	round: RoundNumber;
	category: string;
	labelPlayerId: PlayerId | null;
	labelText: string | null;
	labelNormalized: string | null;
	labelSubmittedAt: number | null;
	betPlayerId: PlayerId;
	outcome: RoundOutcome;
	resolvedAt: number;
}

export interface PersistedClip {
	id: ClipId;
	matchId: MatchId;
	payload: ClipPayload;
	createdAt: number;
}

export interface PersistedParticipantRecord {
	playerId: PlayerId;
	alias: string;
	role: RoundRole;
	tokenHash: string;
}

export interface PersistedRoundRecord {
	round: RoundNumber;
	category: string;
	label: PersistedLabel | null;
	bet: PersistedBet | null;
	resolution: PersistedRoundResolution | null;
}

export interface PersistedMatchState {
	match: PersistedMatch;
	participants: [PersistedParticipantRecord, PersistedParticipantRecord];
	strokes: PersistedStroke[];
	rounds: [PersistedRoundRecord, PersistedRoundRecord];
	clipId: ClipId | null;
}

export interface GameRepository {
	createMatch(match: PersistedMatch, participants: readonly CreateParticipantRecord[]): void;
	saveMatch(
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[],
		clip?: PersistedClip
	): void;
	createStroke(stroke: NewStroke): void;
	appendStrokePoints(matchId: MatchId, strokeId: StrokeId, points: readonly StrokePoint[], updatedAt: number): void;
	endStroke(matchId: MatchId, strokeId: StrokeId, endedAt: number): void;
	saveLabel(label: PersistedLabel): void;
	saveBet(bet: PersistedBet): void;
	resolveRound(
		resolution: PersistedRoundResolution,
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[]
	): void;
	listActiveMatchIds(): MatchId[];
	findLatestMatchIdByTokenHash(tokenHash: string): MatchId | null;
	loadMatchState(matchId: MatchId): PersistedMatchState;
	loadMatchIdentity(matchId: MatchId): {
		match: PersistedMatch;
		participants: [PersistedParticipantRecord, PersistedParticipantRecord];
	} | null;
	abandonMatchById(matchId: MatchId, at: number, reason: AbandonedReason): void;
	close(): void;
}
