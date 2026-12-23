import type {
	DrawKind,
	GamePhase,
	MatchId,
	PlayerId,
	RoundNumber,
	RoundRole,
	StrokeId,
	StrokePoint,
	StrokeView
} from '../src/lib/protocol';

export type MatchStatus = 'active' | 'complete' | 'abandoned';
export type AbandonedReason = 'disconnect' | 'persistence';
export type MatchOrigin = 'queue' | 'invite' | 'rematch';

export interface AggregateMatchMetrics {
	completedMatches: number;
	abandonedMatches: number;
	activeMatches: number;
	rematches: number;
}

export interface PersistedMatch {
	id: MatchId;
	status: MatchStatus;
	origin: MatchOrigin;
	phase: GamePhase;
	round: RoundNumber;
	round1Category: string;
	round2Category: string;
	round1Prompt: string;
	round2Prompt: string;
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

export interface PersistedRoundResult {
	matchId: MatchId;
	round: RoundNumber;
	category: string;
	prompt: string;
	guessed: boolean;
	timeMs: number;
	attempts: number;
	resolvedAt: number;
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
	prompt: string;
	result: PersistedRoundResult | null;
}

export interface PersistedMatchState {
	match: PersistedMatch;
	participants: [PersistedParticipantRecord, PersistedParticipantRecord];
	strokes: PersistedStroke[];
	rounds: [PersistedRoundRecord, PersistedRoundRecord];
}

export interface MatchIdentity {
	match: PersistedMatch;
	participants: [PersistedParticipantRecord, PersistedParticipantRecord];
}

export type MatchCommand =
	| {
			type: 'create-match';
			match: PersistedMatch;
			participants: readonly CreateParticipantRecord[];
	  }
	| {
			type: 'save-match';
			match: PersistedMatch;
			roles?: readonly ParticipantRoleRecord[];
	  }
	| { type: 'stroke-start'; stroke: NewStroke }
	| {
			type: 'stroke-points';
			matchId: MatchId;
			strokeId: StrokeId;
			points: readonly StrokePoint[];
			updatedAt: number;
	  }
	| { type: 'stroke-end'; matchId: MatchId; strokeId: StrokeId; endedAt: number }
	| {
			type: 'resolve-round';
			resolution: PersistedRoundResult;
			match: PersistedMatch;
			roles?: readonly ParticipantRoleRecord[];
	  }
	| { type: 'abandon-match'; matchId: MatchId; at: number; reason: AbandonedReason };

export type MatchLoad =
	| { kind: 'ok'; state: PersistedMatchState }
	| { kind: 'missing' }
	| { kind: 'corrupt'; identity: MatchIdentity | null };

export interface MatchStore {
	commit(command: MatchCommand): void;
	loadMatch(matchId: MatchId): MatchLoad;
	listActiveMatchIds(): MatchId[];
	findLatestMatchIdByTokenHash(tokenHash: string): MatchId | null;
	metrics(): AggregateMatchMetrics;
	close(): void;
}
