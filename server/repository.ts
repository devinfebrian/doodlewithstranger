import type {
	GamePhase,
	MatchId,
	PlayerId,
	RoundNumber,
	RoundOutcome,
	RoundRole,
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

export interface GameRepository {
	createMatch(match: PersistedMatch, participants: readonly CreateParticipantRecord[]): void;
	saveMatch(match: PersistedMatch, roles?: readonly ParticipantRoleRecord[]): void;
	saveStroke(stroke: PersistedStroke): void;
	saveLabel(label: PersistedLabel): void;
	saveBet(bet: PersistedBet): void;
	resolveRound(
		resolution: PersistedRoundResolution,
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[]
	): void;
	close(): void;
}
