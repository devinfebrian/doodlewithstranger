import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as v from 'valibot';
import { parseClipPayload, type ClipPayload } from '../src/lib/clip';
import {
	GAME_PHASES,
	MAX_POINTS_PER_STROKE,
	StrokePointSchema,
	isClipId,
	type ClipId,
	type DrawKind,
	type GamePhase,
	type MatchId,
	type PlayerId,
	type RoundNumber,
	type RoundOutcome,
	type RoundRole,
	type StrokeId,
	type StrokePoint
} from '../src/lib/protocol';
import type {
	AbandonedReason,
	CreateParticipantRecord,
	GameRepository,
	MatchStatus,
	NewStroke,
	ParticipantRoleRecord,
	PersistedBet,
	PersistedClip,
	PersistedLabel,
	PersistedMatch,
	PersistedMatchState,
	PersistedParticipantRecord,
	PersistedRoundRecord,
	PersistedRoundResolution,
	PersistedStroke
} from './repository';

export const DEFAULT_DATABASE_PATH = 'data/doodle.db';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
	id TEXT PRIMARY KEY,
	status TEXT NOT NULL CHECK (status IN ('active', 'complete', 'abandoned')),
	phase TEXT NOT NULL,
	round INTEGER NOT NULL CHECK (round IN (1, 2)),
	round1_category TEXT NOT NULL,
	round2_category TEXT NOT NULL,
	phase_started_at INTEGER,
	phase_deadline INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	completed_at INTEGER,
	abandoned_at INTEGER,
	abandoned_reason TEXT CHECK (abandoned_reason IN ('disconnect', 'persistence')),
	round1_scribbler_id TEXT NOT NULL,
	round1_scribble_revealed INTEGER NOT NULL CHECK (round1_scribble_revealed IN (0, 1)),
	round2_scribble_revealed INTEGER NOT NULL CHECK (round2_scribble_revealed IN (0, 1))
);

CREATE TABLE IF NOT EXISTS participants (
	match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
	player_id TEXT NOT NULL,
	alias TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('A', 'B')),
	token_hash TEXT NOT NULL,
	joined_at INTEGER NOT NULL,
	PRIMARY KEY (match_id, player_id)
);

CREATE TABLE IF NOT EXISTS strokes (
	match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
	stroke_id TEXT NOT NULL,
	round INTEGER NOT NULL CHECK (round IN (1, 2)),
	kind TEXT NOT NULL CHECK (kind IN ('scribble', 'finish')),
	player_id TEXT NOT NULL,
	started_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	ended_at INTEGER,
	PRIMARY KEY (match_id, stroke_id),
	FOREIGN KEY (match_id, player_id) REFERENCES participants(match_id, player_id)
);

CREATE TABLE IF NOT EXISTS stroke_batches (
	match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
	stroke_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	points_json TEXT NOT NULL,
	PRIMARY KEY (match_id, stroke_id, seq),
	FOREIGN KEY (match_id, stroke_id) REFERENCES strokes(match_id, stroke_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS round_results (
	match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
	round INTEGER NOT NULL CHECK (round IN (1, 2)),
	category TEXT NOT NULL,
	label_player_id TEXT,
	label_text TEXT,
	label_normalized TEXT,
	label_submitted_at INTEGER,
	bet_player_id TEXT,
	outcome TEXT CHECK (outcome IN ('correct', 'incorrect', 'no_label', 'no_bet')),
	resolved_at INTEGER,
	PRIMARY KEY (match_id, round),
	FOREIGN KEY (match_id, label_player_id) REFERENCES participants(match_id, player_id),
	FOREIGN KEY (match_id, bet_player_id) REFERENCES participants(match_id, player_id)
);

CREATE TABLE IF NOT EXISTS bets (
	match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
	round INTEGER NOT NULL CHECK (round IN (1, 2)),
	player_id TEXT NOT NULL,
	guess_text TEXT,
	guess_normalized TEXT,
	outcome TEXT CHECK (outcome IN ('correct', 'incorrect', 'no_label', 'no_bet')),
	submitted_at INTEGER,
	resolved_at INTEGER,
	PRIMARY KEY (match_id, round, player_id),
	FOREIGN KEY (match_id, player_id) REFERENCES participants(match_id, player_id)
);

CREATE TABLE IF NOT EXISTS clips (
	id TEXT PRIMARY KEY,
	match_id TEXT NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
	payload_json TEXT NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_strokes_match_round ON strokes(match_id, round);
CREATE INDEX IF NOT EXISTS idx_bets_match_round ON bets(match_id, round);
CREATE INDEX IF NOT EXISTS idx_participants_token_hash ON participants(token_hash);
`;

export function resolveDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
	const raw = env.DOODLE_DB_PATH;
	if (raw === undefined || raw.trim() === '') return DEFAULT_DATABASE_PATH;
	return raw.trim();
}

export class SqliteGameRepository implements GameRepository {
	private readonly db: Database;

	constructor(path: string) {
		if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
		this.db = new Database(path, { create: true });
		this.db.run('PRAGMA journal_mode = WAL');
		this.db.run('PRAGMA foreign_keys = ON');
		this.db.run('PRAGMA busy_timeout = 5000');
		this.db.exec(SCHEMA);
		const columns = this.db.query('PRAGMA table_info(matches)').all() as Array<{ name: string }>;
		const names = new Set(columns.map((column) => column.name));
		for (const required of [
			'round1_scribbler_id',
			'round1_scribble_revealed',
			'round2_scribble_revealed'
		]) {
			if (!names.has(required)) {
				throw new Error(
					'Legacy doodle database schema: matches table is missing restore-fact columns. Delete the database file and restart.'
				);
			}
		}
	}

	createMatch(match: PersistedMatch, participants: readonly CreateParticipantRecord[]): void {
		if (participants.length !== 2) throw new Error('A match needs exactly two participants');
		this.transaction(() => {
			this.run(
				`INSERT INTO matches (
					id, status, phase, round, round1_category, round2_category,
					phase_started_at, phase_deadline, created_at, updated_at,
					completed_at, abandoned_at, abandoned_reason,
					round1_scribbler_id, round1_scribble_revealed, round2_scribble_revealed
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				[
					match.id,
					match.status,
					match.phase,
					match.round,
					match.round1Category,
					match.round2Category,
					match.phaseStartedAt,
					match.phaseDeadline,
					match.createdAt,
					match.updatedAt,
					match.completedAt,
					match.abandonedAt,
					match.abandonedReason,
					match.round1ScribblerId,
					match.round1ScribbleRevealed ? 1 : 0,
					match.round2ScribbleRevealed ? 1 : 0
				]
			);
			for (const participant of participants) {
				this.run(
					`INSERT INTO participants (match_id, player_id, alias, role, token_hash, joined_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
					[
						match.id,
						participant.playerId,
						participant.alias,
						participant.role,
						participant.tokenHash,
						match.createdAt
					]
				);
			}
		});
	}

	saveMatch(
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[],
		clip?: PersistedClip
	): void {
		this.transaction(() => {
			this.writeMatch(match);
			if (roles) this.writeRoles(match.id, roles);
			if (clip) {
				this.run(
					`INSERT INTO clips (id, match_id, payload_json, created_at) VALUES (?, ?, ?, ?)`,
					[clip.id, clip.matchId, JSON.stringify(clip.payload), clip.createdAt]
				);
			}
		});
	}

	createStroke(stroke: NewStroke): void {
		this.transaction(() => {
			this.run(
				`INSERT INTO strokes (
					match_id, stroke_id, round, kind, player_id,
					started_at, updated_at, ended_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
				[
					stroke.matchId,
					stroke.strokeId,
					stroke.round,
					stroke.kind,
					stroke.playerId,
					stroke.startedAt,
					stroke.updatedAt
				]
			);
			this.run(
				'INSERT INTO stroke_batches (match_id, stroke_id, seq, points_json) VALUES (?, ?, 0, ?)',
				[stroke.matchId, stroke.strokeId, JSON.stringify([stroke.firstPoint])]
			);
		});
	}

	appendStrokePoints(
		matchId: MatchId,
		strokeId: StrokeId,
		points: readonly StrokePoint[],
		updatedAt: number
	): void {
		this.transaction(() => {
			const row = this.db
				.query('SELECT COALESCE(MAX(seq), -1) + 1 AS next_seq FROM stroke_batches WHERE match_id = ? AND stroke_id = ?')
				.get(matchId, strokeId) as { next_seq: number };
			this.run(
				'INSERT INTO stroke_batches (match_id, stroke_id, seq, points_json) VALUES (?, ?, ?, ?)',
				[matchId, strokeId, row.next_seq, JSON.stringify(points)]
			);
			this.run('UPDATE strokes SET updated_at = ? WHERE match_id = ? AND stroke_id = ?', [
				updatedAt,
				matchId,
				strokeId
			]);
		});
	}

	endStroke(matchId: MatchId, strokeId: StrokeId, endedAt: number): void {
		this.transaction(() => {
			this.run(
				'UPDATE strokes SET updated_at = ?, ended_at = ? WHERE match_id = ? AND stroke_id = ?',
				[endedAt, endedAt, matchId, strokeId]
			);
		});
	}

	saveLabel(label: PersistedLabel): void {
		this.transaction(() => {
			this.run(
				`INSERT INTO round_results (
					match_id, round, category, label_player_id, label_text,
					label_normalized, label_submitted_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				[
					label.matchId,
					label.round,
					label.category,
					label.playerId,
					label.text,
					label.normalizedText,
					label.submittedAt
				]
			);
		});
	}

	saveBet(bet: PersistedBet): void {
		this.transaction(() => {
			this.run(
				`INSERT INTO bets (
					match_id, round, player_id, guess_text, guess_normalized,
					outcome, submitted_at, resolved_at
				) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
				[
					bet.matchId,
					bet.round,
					bet.playerId,
					bet.guess,
					bet.normalizedGuess,
					bet.submittedAt
				]
			);
		});
	}

	resolveRound(
		resolution: PersistedRoundResolution,
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[]
	): void {
		this.transaction(() => {
			this.writeMatch(match);
			if (roles) this.writeRoles(match.id, roles);
			this.run(
				`INSERT INTO round_results (
					match_id, round, category, label_player_id, label_text,
					label_normalized, label_submitted_at, bet_player_id, outcome, resolved_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(match_id, round) DO UPDATE SET
					category = excluded.category,
					label_player_id = excluded.label_player_id,
					label_text = excluded.label_text,
					label_normalized = excluded.label_normalized,
					label_submitted_at = excluded.label_submitted_at,
					bet_player_id = excluded.bet_player_id,
					outcome = excluded.outcome,
					resolved_at = excluded.resolved_at`,
				[
					resolution.matchId,
					resolution.round,
					resolution.category,
					resolution.labelPlayerId,
					resolution.labelText,
					resolution.labelNormalized,
					resolution.labelSubmittedAt,
					resolution.betPlayerId,
					resolution.outcome,
					resolution.resolvedAt
				]
			);
			this.run(
				`INSERT INTO bets (
					match_id, round, player_id, guess_text, guess_normalized,
					outcome, submitted_at, resolved_at
				) VALUES (?, ?, ?, NULL, NULL, ?, NULL, ?)
				ON CONFLICT(match_id, round, player_id) DO UPDATE SET
					outcome = excluded.outcome,
					resolved_at = excluded.resolved_at`,
				[
					resolution.matchId,
					resolution.round,
					resolution.betPlayerId,
					resolution.outcome,
					resolution.resolvedAt
				]
			);
		});
	}

	listActiveMatchIds(): MatchId[] {
		const rows = this.db
			.query("SELECT id FROM matches WHERE status = 'active' ORDER BY created_at ASC, rowid ASC")
			.all() as Array<{ id: string }>;
		return rows.map((row) => row.id as MatchId);
	}

	findLatestMatchIdByTokenHash(tokenHash: string): MatchId | null {
		const row = this.db
			.query(
				`SELECT m.id FROM participants p
				 JOIN matches m ON m.id = p.match_id
				 WHERE p.token_hash = ?
				 ORDER BY m.created_at DESC, m.rowid DESC
				 LIMIT 1`
			)
			.get(tokenHash) as { id: string } | null;
		return row ? (row.id as MatchId) : null;
	}

	loadMatchIdentity(matchId: MatchId): {
		match: PersistedMatch;
		participants: [PersistedParticipantRecord, PersistedParticipantRecord];
	} | null {
		const matchRow = this.db.query('SELECT * FROM matches WHERE id = ?').get(matchId) as
			| MatchRow
			| null;
		if (!matchRow) return null;
		if (!GAME_PHASES.includes(matchRow.phase as GamePhase)) {
			throw new Error('Invalid persisted phase');
		}
		if (
			matchRow.status !== 'active' &&
			matchRow.status !== 'complete' &&
			matchRow.status !== 'abandoned'
		) {
			throw new Error('Invalid persisted match status');
		}
		if (matchRow.round !== 1 && matchRow.round !== 2) {
			throw new Error('Invalid persisted round');
		}
		if (
			(matchRow.round1_scribble_revealed !== 0 && matchRow.round1_scribble_revealed !== 1) ||
			(matchRow.round2_scribble_revealed !== 0 && matchRow.round2_scribble_revealed !== 1)
		) {
			throw new Error('Invalid persisted scribble revealed flags');
		}
		const participantRows = this.db
			.query(
				`SELECT player_id, alias, role, token_hash
				 FROM participants WHERE match_id = ? ORDER BY role ASC`
			)
			.all(matchId) as ParticipantRow[];
		if (participantRows.length !== 2) {
			throw new Error('A match needs exactly two participants');
		}
		const participants = participantRows.map(
			(row): PersistedParticipantRecord => ({
				playerId: row.player_id as PlayerId,
				alias: row.alias,
				role: row.role as RoundRole,
				tokenHash: row.token_hash
			})
		) as [PersistedParticipantRecord, PersistedParticipantRecord];
		if (!participants.some((participant) => participant.playerId === (matchRow.round1_scribbler_id as PlayerId))) {
			throw new Error('Persisted round-1 scribbler is not a participant');
		}
		const match: PersistedMatch = {
			id: matchRow.id as MatchId,
			status: matchRow.status as MatchStatus,
			phase: matchRow.phase as GamePhase,
			round: matchRow.round as RoundNumber,
			round1Category: matchRow.round1_category,
			round2Category: matchRow.round2_category,
			phaseStartedAt: matchRow.phase_started_at,
			phaseDeadline: matchRow.phase_deadline,
			createdAt: matchRow.created_at,
			updatedAt: matchRow.updated_at,
			completedAt: matchRow.completed_at,
			abandonedAt: matchRow.abandoned_at,
			abandonedReason: matchRow.abandoned_reason as AbandonedReason | null,
			round1ScribblerId: matchRow.round1_scribbler_id as PlayerId,
			round1ScribbleRevealed: matchRow.round1_scribble_revealed === 1,
			round2ScribbleRevealed: matchRow.round2_scribble_revealed === 1
		};
		return { match, participants };
	}

	abandonMatchById(matchId: MatchId, at: number, reason: AbandonedReason): void {
		this.run(
			`UPDATE matches SET
				status = 'abandoned', phase = 'abandoned', phase_deadline = NULL,
				completed_at = NULL, abandoned_at = ?, abandoned_reason = ?, updated_at = ?
			 WHERE id = ?`,
			[at, reason, at, matchId]
		);
	}

	close(): void {
		this.db.close();
	}

	loadMatchState(matchId: MatchId): PersistedMatchState {
		const matchRow = this.db.query('SELECT * FROM matches WHERE id = ?').get(matchId) as
			| MatchRow
			| null;
		if (!matchRow) throw new Error('Match row not found');
		if (!GAME_PHASES.includes(matchRow.phase as GamePhase)) {
			throw new Error('Invalid persisted phase');
		}
		if (
			matchRow.status !== 'active' &&
			matchRow.status !== 'complete' &&
			matchRow.status !== 'abandoned'
		) {
			throw new Error('Invalid persisted match status');
		}
		if (matchRow.round !== 1 && matchRow.round !== 2) {
			throw new Error('Invalid persisted round');
		}
		const match: PersistedMatch = {
			id: matchRow.id as MatchId,
			status: matchRow.status as MatchStatus,
			phase: matchRow.phase as GamePhase,
			round: matchRow.round as RoundNumber,
			round1Category: matchRow.round1_category,
			round2Category: matchRow.round2_category,
			phaseStartedAt: matchRow.phase_started_at,
			phaseDeadline: matchRow.phase_deadline,
			createdAt: matchRow.created_at,
			updatedAt: matchRow.updated_at,
			completedAt: matchRow.completed_at,
			abandonedAt: matchRow.abandoned_at,
			abandonedReason: matchRow.abandoned_reason as AbandonedReason | null,
			round1ScribblerId: matchRow.round1_scribbler_id as PlayerId,
			round1ScribbleRevealed: matchRow.round1_scribble_revealed === 1,
			round2ScribbleRevealed: matchRow.round2_scribble_revealed === 1
		};
		if (
			(matchRow.round1_scribble_revealed !== 0 && matchRow.round1_scribble_revealed !== 1) ||
			(matchRow.round2_scribble_revealed !== 0 && matchRow.round2_scribble_revealed !== 1)
		) {
			throw new Error('Invalid persisted scribble revealed flags');
		}

		const participantRows = this.db
			.query(
				`SELECT player_id, alias, role, token_hash
				 FROM participants WHERE match_id = ? ORDER BY role ASC`
			)
			.all(matchId) as ParticipantRow[];
		if (participantRows.length !== 2) {
			throw new Error('A match needs exactly two participants');
		}
		const participants = participantRows.map(
			(row): PersistedParticipantRecord => ({
				playerId: row.player_id as PlayerId,
				alias: row.alias,
				role: row.role as RoundRole,
				tokenHash: row.token_hash
			})
		) as [PersistedParticipantRecord, PersistedParticipantRecord];
		if (!participants.some((participant) => participant.playerId === match.round1ScribblerId)) {
			throw new Error('Persisted round-1 scribbler is not a participant');
		}

		const strokeRows = this.db
			.query(
				`SELECT stroke_id, round, kind, player_id, started_at, updated_at, ended_at
				 FROM strokes WHERE match_id = ? ORDER BY round ASC, started_at ASC, rowid ASC`
			)
			.all(matchId) as StrokeRow[];
		const batchRows = this.db
			.query(
				`SELECT stroke_id, points_json FROM stroke_batches
				 WHERE match_id = ? ORDER BY stroke_id ASC, seq ASC`
			)
			.all(matchId) as Array<{ stroke_id: string; points_json: string }>;
		const pointsByStroke = new Map<string, StrokePoint[]>();
		for (const batch of batchRows) {
			const points: unknown = JSON.parse(batch.points_json);
			if (!Array.isArray(points) || points.length === 0) {
				throw new Error('Invalid stroke points');
			}
			const validated: StrokePoint[] = [];
			for (const point of points) {
				const parsed = v.safeParse(StrokePointSchema, point);
				if (!parsed.success) throw new Error('Invalid stroke point');
				validated.push(parsed.output);
			}
			const existing = pointsByStroke.get(batch.stroke_id);
			if (existing) {
				existing.push(...validated);
				if (existing.length > MAX_POINTS_PER_STROKE) throw new Error('Stroke point limit exceeded');
			} else {
				if (validated.length > MAX_POINTS_PER_STROKE) throw new Error('Stroke point limit exceeded');
				pointsByStroke.set(batch.stroke_id, validated);
			}
		}
		const strokes: PersistedStroke[] = strokeRows.map((row) => {
			const points = pointsByStroke.get(row.stroke_id);
			if (!points) throw new Error('Stroke has no point batches');
			return {
				matchId,
				stroke: {
					id: row.stroke_id as StrokeId,
					round: row.round as RoundNumber,
					kind: row.kind as DrawKind,
					points
				},
				playerId: row.player_id as PlayerId,
				startedAt: row.started_at,
				updatedAt: row.updated_at,
				endedAt: row.ended_at
			};
		});

		const resultRows = this.db
			.query('SELECT * FROM round_results WHERE match_id = ? ORDER BY round ASC')
			.all(matchId) as RoundResultRow[];
		const betRows = this.db
			.query('SELECT * FROM bets WHERE match_id = ? ORDER BY round ASC')
			.all(matchId) as BetRow[];
		const rounds = ([1, 2] as const).map((round): PersistedRoundRecord => {
			const category = round === 1 ? match.round1Category : match.round2Category;
			const result = resultRows.find((row) => row.round === round) ?? null;
			const betRow = betRows.find((row) => row.round === round) ?? null;

			let label: PersistedLabel | null = null;
			if (result && result.label_text !== null) {
				if (
					result.label_player_id === null ||
					result.label_normalized === null ||
					result.label_submitted_at === null
				) {
					throw new Error('Incomplete persisted label');
				}
				label = {
					matchId,
					round,
					category,
					playerId: result.label_player_id as PlayerId,
					text: result.label_text,
					normalizedText: result.label_normalized,
					submittedAt: result.label_submitted_at
				};
			}

			let bet: PersistedBet | null = null;
			if (betRow && betRow.guess_text !== null) {
				if (
					betRow.guess_normalized === null ||
					betRow.submitted_at === null ||
					!betRow.player_id
				) {
					throw new Error('Incomplete persisted bet');
				}
				bet = {
					matchId,
					round,
					playerId: betRow.player_id as PlayerId,
					guess: betRow.guess_text,
					normalizedGuess: betRow.guess_normalized,
					submittedAt: betRow.submitted_at
				};
			}

			let resolution: PersistedRoundResolution | null = null;
			if (result && result.outcome !== null && result.resolved_at !== null) {
				if (result.bet_player_id === null) {
					throw new Error('Resolved round missing bet player');
				}
				resolution = {
					matchId,
					round,
					category,
					labelPlayerId: result.label_player_id as PlayerId | null,
					labelText: result.label_text,
					labelNormalized: result.label_normalized,
					labelSubmittedAt: result.label_submitted_at,
					betPlayerId: result.bet_player_id as PlayerId,
					outcome: result.outcome as RoundOutcome,
					resolvedAt: result.resolved_at
				};
			} else if (result && (result.outcome !== null || result.resolved_at !== null)) {
				throw new Error('Incomplete persisted round resolution');
			}

			return { round, category, label, bet, resolution };
		}) as [PersistedRoundRecord, PersistedRoundRecord];

		const clipRow = this.db.query('SELECT id FROM clips WHERE match_id = ?').get(matchId) as
			| { id: string }
			| null;
		return {
			match,
			participants,
			strokes,
			rounds,
			clipId: clipRow ? (clipRow.id as ClipId) : null
		};
	}

	private writeMatch(match: PersistedMatch): void {
		const result = this.db
			.query(
				`UPDATE matches SET
					status = ?, phase = ?, round = ?, round1_category = ?, round2_category = ?,
					phase_started_at = ?, phase_deadline = ?, updated_at = ?,
					completed_at = ?, abandoned_at = ?, abandoned_reason = ?,
					round1_scribbler_id = ?, round1_scribble_revealed = ?, round2_scribble_revealed = ?
				 WHERE id = ?`
			)
			.run(
				match.status,
				match.phase,
				match.round,
				match.round1Category,
				match.round2Category,
				match.phaseStartedAt,
				match.phaseDeadline,
				match.updatedAt,
				match.completedAt,
				match.abandonedAt,
				match.abandonedReason,
				match.round1ScribblerId,
				match.round1ScribbleRevealed ? 1 : 0,
				match.round2ScribbleRevealed ? 1 : 0,
				match.id
			);
		if (result.changes !== 1) throw new Error('Match row not found');
	}

	private writeRoles(matchId: PersistedMatch['id'], roles: readonly ParticipantRoleRecord[]): void {
		for (const role of roles) {
			const result = this.db
				.query('UPDATE participants SET role = ? WHERE match_id = ? AND player_id = ?')
				.run(role.role, matchId, role.playerId);
			if (result.changes !== 1) throw new Error('Participant row not found');
		}
	}

	private run(sql: string, params: SQLQueryBindings[]): void {
		this.db.query(sql).run(...params);
	}

	private transaction<T>(operation: () => T): T {
		this.db.run('BEGIN IMMEDIATE');
		try {
			const result = operation();
			this.db.run('COMMIT');
			return result;
		} catch (error) {
			this.db.run('ROLLBACK');
			throw error;
		}
	}
}

interface MatchRow {
	id: string;
	status: string;
	phase: string;
	round: number;
	round1_category: string;
	round2_category: string;
	phase_started_at: number | null;
	phase_deadline: number | null;
	created_at: number;
	updated_at: number;
	completed_at: number | null;
	abandoned_at: number | null;
	abandoned_reason: string | null;
	round1_scribbler_id: string;
	round1_scribble_revealed: number;
	round2_scribble_revealed: number;
}

interface ParticipantRow {
	player_id: string;
	alias: string;
	role: string;
	token_hash: string;
}

interface StrokeRow {
	stroke_id: string;
	round: number;
	kind: string;
	player_id: string;
	started_at: number;
	updated_at: number;
	ended_at: number | null;
}

interface RoundResultRow {
	round: number;
	category: string;
	label_player_id: string | null;
	label_text: string | null;
	label_normalized: string | null;
	label_submitted_at: number | null;
	bet_player_id: string | null;
	outcome: string | null;
	resolved_at: number | null;
}

interface BetRow {
	round: number;
	player_id: string;
	guess_text: string | null;
	guess_normalized: string | null;
	submitted_at: number | null;
}

export function openGameRepository(path: string = resolveDatabasePath()): SqliteGameRepository {
	return new SqliteGameRepository(path);
}

export function readClip(
	clipId: string,
	path: string = resolveDatabasePath()
): ClipPayload | null {
	if (!isClipId(clipId)) return null;
	let db: Database | null = null;
	try {
		db = new Database(path, { readonly: true });
		db.run('PRAGMA busy_timeout = 5000');
		const row = db.query('SELECT payload_json FROM clips WHERE id = ?').get(clipId) as {
			payload_json: string;
		} | null;
		if (!row) return null;
		return parseClipPayload(row.payload_json);
	} catch {
		return null;
	} finally {
		try {
			db?.close();
		} catch {
			// Ignore close errors for a best-effort public read.
		}
	}
}
