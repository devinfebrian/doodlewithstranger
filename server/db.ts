import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
	CreateParticipantRecord,
	GameRepository,
	ParticipantRoleRecord,
	PersistedBet,
	PersistedLabel,
	PersistedMatch,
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
	abandoned_reason TEXT CHECK (abandoned_reason IN ('disconnect', 'persistence'))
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
	points_json TEXT NOT NULL,
	started_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	ended_at INTEGER,
	PRIMARY KEY (match_id, stroke_id),
	FOREIGN KEY (match_id, player_id) REFERENCES participants(match_id, player_id)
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

CREATE INDEX IF NOT EXISTS idx_strokes_match_round ON strokes(match_id, round);
CREATE INDEX IF NOT EXISTS idx_bets_match_round ON bets(match_id, round);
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
	}

	createMatch(match: PersistedMatch, participants: readonly CreateParticipantRecord[]): void {
		if (participants.length !== 2) throw new Error('A match needs exactly two participants');
		this.transaction(() => {
			this.run(
				`INSERT INTO matches (
					id, status, phase, round, round1_category, round2_category,
					phase_started_at, phase_deadline, created_at, updated_at,
					completed_at, abandoned_at, abandoned_reason
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
					match.abandonedReason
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

	saveMatch(match: PersistedMatch, roles?: readonly ParticipantRoleRecord[]): void {
		this.transaction(() => {
			this.writeMatch(match);
			if (roles) this.writeRoles(match.id, roles);
		});
	}

	saveStroke(stroke: PersistedStroke): void {
		this.transaction(() => {
			this.run(
				`INSERT INTO strokes (
					match_id, stroke_id, round, kind, player_id, points_json,
					started_at, updated_at, ended_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(match_id, stroke_id) DO UPDATE SET
					round = excluded.round,
					kind = excluded.kind,
					player_id = excluded.player_id,
					points_json = excluded.points_json,
					started_at = excluded.started_at,
					updated_at = excluded.updated_at,
					ended_at = excluded.ended_at`,
				[
					stroke.matchId,
					stroke.stroke.id,
					stroke.stroke.round,
					stroke.stroke.kind,
					stroke.playerId,
					JSON.stringify(stroke.stroke.points),
					stroke.startedAt,
					stroke.updatedAt,
					stroke.endedAt
				]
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

	close(): void {
		this.db.close();
	}

	private writeMatch(match: PersistedMatch): void {
		const result = this.db
			.query(
				`UPDATE matches SET
					status = ?, phase = ?, round = ?, round1_category = ?, round2_category = ?,
					phase_started_at = ?, phase_deadline = ?, updated_at = ?,
					completed_at = ?, abandoned_at = ?, abandoned_reason = ?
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

export function openGameRepository(path: string = resolveDatabasePath()): SqliteGameRepository {
	return new SqliteGameRepository(path);
}
