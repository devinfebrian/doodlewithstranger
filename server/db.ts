import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as v from 'valibot';
import {
	ABANDONED_REASONS,
	GAME_PHASES,
	MAX_POINTS_PER_STROKE,
	StrokePointSchema,
	type DrawKind,
	type GamePhase,
	type MatchId,
	type PlayerId,
	type RoundNumber,
	type RoundRole,
	type StrokeId,
	type StrokePoint
} from '../src/lib/protocol';
import type {
	AbandonedReason,
	AggregateMatchMetrics,
	CreateParticipantRecord,
	MatchCommand,
	MatchIdentity,
	MatchLoad,
	MatchOrigin,
	MatchStatus,
	MatchStore,
	NewStroke,
	ParticipantRoleRecord,
	PersistedMatch,
	PersistedMatchState,
	PersistedParticipantRecord,
	PersistedRoundRecord,
	PersistedRoundResult,
	PersistedStroke
} from './repository';

export const DEFAULT_DATABASE_PATH = 'data/doodle.db';
const SCHEMA_VERSION = 3;
const LEGACY_TABLES = [
	'stroke_batches',
	'strokes',
	'round_results',
	'bets',
	'clips',
	'participants',
	'matches'
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
	id TEXT PRIMARY KEY,
	status TEXT NOT NULL CHECK (status IN ('active', 'complete', 'abandoned')),
	origin TEXT NOT NULL CHECK (origin IN ('queue', 'invite', 'rematch')),
	phase TEXT NOT NULL,
	round INTEGER NOT NULL CHECK (round IN (1, 2)),
	round1_category TEXT NOT NULL,
	round2_category TEXT NOT NULL,
	round1_prompt TEXT NOT NULL,
	round2_prompt TEXT NOT NULL,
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
	kind TEXT NOT NULL CHECK (kind IN ('draw')),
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
	prompt TEXT NOT NULL,
	guessed INTEGER NOT NULL CHECK (guessed IN (0, 1)),
	time_ms INTEGER NOT NULL,
	attempts INTEGER NOT NULL,
	resolved_at INTEGER NOT NULL,
	PRIMARY KEY (match_id, round)
);

CREATE INDEX IF NOT EXISTS idx_strokes_match_round ON strokes(match_id, round);
CREATE INDEX IF NOT EXISTS idx_participants_token_hash ON participants(token_hash);
`;

export function resolveDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
	const raw = env.DOODLE_DB_PATH;
	if (raw === undefined || raw.trim() === '') return DEFAULT_DATABASE_PATH;
	return raw.trim();
}

export class SqliteMatchStore implements MatchStore {
	private readonly db: Database;

	constructor(path: string) {
		if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
		this.db = new Database(path, { create: true });
		this.db.run('PRAGMA journal_mode = WAL');
		this.db.run('PRAGMA foreign_keys = ON');
		this.db.run('PRAGMA busy_timeout = 5000');
		this.resetLegacySchema();
	}

	private resetLegacySchema(): void {
		const versionRow = this.db.query('PRAGMA user_version').get() as { user_version: number };
		const tables = this.db
			.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
			.all() as Array<{ name: string }>;
		if (versionRow.user_version !== SCHEMA_VERSION && tables.length > 0) {
			for (const table of LEGACY_TABLES) {
				this.db.exec(`DROP TABLE IF EXISTS ${table}`);
			}
			console.warn('[doodle] cleared old doodle database data');
		}
		this.db.exec(SCHEMA);
		this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
	}

	commit(command: MatchCommand): void {
		switch (command.type) {
			case 'create-match':
				this.createMatch(command.match, command.participants);
				return;
			case 'save-match':
				this.saveMatch(command.match, command.roles);
				return;
			case 'stroke-start':
				this.createStroke(command.stroke);
				return;
			case 'stroke-points':
				this.appendStrokePoints(
					command.matchId,
					command.strokeId,
					command.points,
					command.updatedAt
				);
				return;
			case 'stroke-end':
				this.endStroke(command.matchId, command.strokeId, command.endedAt);
				return;
			case 'resolve-round':
				this.resolveRound(command.resolution, command.match, command.roles);
				return;
			case 'abandon-match':
				this.abandonMatchById(command.matchId, command.at, command.reason);
				return;
			default: {
				const unreachable: never = command;
				throw new Error(`Unhandled match command: ${JSON.stringify(unreachable)}`);
			}
		}
	}

	private createMatch(match: PersistedMatch, participants: readonly CreateParticipantRecord[]): void {
		if (participants.length !== 2) throw new Error('A match needs exactly two participants');
		this.transaction(() => {
			this.run(
				`INSERT INTO matches (
					id, status, origin, phase, round, round1_category, round2_category,
					round1_prompt, round2_prompt, phase_started_at, phase_deadline,
					created_at, updated_at, completed_at, abandoned_at, abandoned_reason
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				[
					match.id,
					match.status,
					match.origin,
					match.phase,
					match.round,
					match.round1Category,
					match.round2Category,
					match.round1Prompt,
					match.round2Prompt,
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

	private saveMatch(match: PersistedMatch, roles?: readonly ParticipantRoleRecord[]): void {
		this.transaction(() => {
			this.writeMatch(match);
			if (roles) this.writeRoles(match.id, roles);
		});
	}

	private createStroke(stroke: NewStroke): void {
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

	private appendStrokePoints(
		matchId: MatchId,
		strokeId: StrokeId,
		points: readonly StrokePoint[],
		updatedAt: number
	): void {
		this.transaction(() => {
			const row = this.db
				.query(
					'SELECT COALESCE(MAX(seq), -1) + 1 AS next_seq FROM stroke_batches WHERE match_id = ? AND stroke_id = ?'
				)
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

	private endStroke(matchId: MatchId, strokeId: StrokeId, endedAt: number): void {
		this.transaction(() => {
			this.run(
				'UPDATE strokes SET updated_at = ?, ended_at = ? WHERE match_id = ? AND stroke_id = ?',
				[endedAt, endedAt, matchId, strokeId]
			);
		});
	}

	private resolveRound(
		resolution: PersistedRoundResult,
		match: PersistedMatch,
		roles?: readonly ParticipantRoleRecord[]
	): void {
		this.transaction(() => {
			this.writeMatch(match);
			if (roles) this.writeRoles(match.id, roles);
			this.run(
				`INSERT INTO round_results (
					match_id, round, category, prompt, guessed, time_ms, attempts, resolved_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(match_id, round) DO UPDATE SET
					category = excluded.category,
					prompt = excluded.prompt,
					guessed = excluded.guessed,
					time_ms = excluded.time_ms,
					attempts = excluded.attempts,
					resolved_at = excluded.resolved_at`,
				[
					resolution.matchId,
					resolution.round,
					resolution.category,
					resolution.prompt,
					resolution.guessed ? 1 : 0,
					resolution.timeMs,
					resolution.attempts,
					resolution.resolvedAt
				]
			);
		});
	}

	metrics(): AggregateMatchMetrics {
		const row = this.db
			.query(
				`SELECT
					COALESCE(SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END), 0) AS completed,
					COALESCE(SUM(CASE WHEN status = 'abandoned' THEN 1 ELSE 0 END), 0) AS abandoned,
					COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
					COALESCE(SUM(CASE WHEN origin = 'rematch' THEN 1 ELSE 0 END), 0) AS rematches
				 FROM matches`
			)
			.get() as { completed: number; abandoned: number; active: number; rematches: number };
		return {
			completedMatches: row.completed,
			abandonedMatches: row.abandoned,
			activeMatches: row.active,
			rematches: row.rematches
		};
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

	loadMatch(matchId: MatchId): MatchLoad {
		let matchRow: MatchRow | null;
		try {
			matchRow = this.db.query('SELECT * FROM matches WHERE id = ?').get(matchId) as
				| MatchRow
				| null;
		} catch {
			return { kind: 'corrupt', identity: null };
		}
		if (!matchRow) return { kind: 'missing' };
		try {
			return { kind: 'ok', state: this.parseMatchState(matchId, matchRow) };
		} catch {
			return { kind: 'corrupt', identity: this.parseMatchIdentity(matchId) };
		}
	}

	private parseMatchIdentity(matchId: MatchId): MatchIdentity | null {
		try {
			const matchRow = this.db.query('SELECT * FROM matches WHERE id = ?').get(matchId) as
				| MatchRow
				| null;
			if (!matchRow) return null;
			const match = parseMatchRow(matchRow);
			return { match, participants: this.loadParticipants(matchId) };
		} catch {
			return null;
		}
	}

	private abandonMatchById(matchId: MatchId, at: number, reason: AbandonedReason): void {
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

	private loadParticipants(
		matchId: MatchId
	): [PersistedParticipantRecord, PersistedParticipantRecord] {
		const rows = this.db
			.query(
				`SELECT player_id, alias, role, token_hash
				 FROM participants WHERE match_id = ? ORDER BY role ASC`
			)
			.all(matchId) as ParticipantRow[];
		if (rows.length !== 2) {
			throw new Error('A match needs exactly two participants');
		}
		const participants = rows.map(
			(row): PersistedParticipantRecord => ({
				playerId: row.player_id as PlayerId,
				alias: row.alias,
				role: row.role as RoundRole,
				tokenHash: row.token_hash
			})
		) as [PersistedParticipantRecord, PersistedParticipantRecord];
		if (participants[0].playerId === participants[1].playerId) {
			throw new Error('Duplicate participant');
		}
		if (participants[0].role === participants[1].role) {
			throw new Error('Participants need opposite roles');
		}
		return participants;
	}

	private parseMatchState(matchId: MatchId, matchRow: MatchRow): PersistedMatchState {
		const match = parseMatchRow(matchRow);
		const participants = this.loadParticipants(matchId);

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
			if (row.kind !== 'draw') throw new Error('Invalid stroke kind');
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
			.query('SELECT * FROM round_results WHERE match_id = ?')
			.all(matchId) as RoundResultRow[];
		const rounds = ([1, 2] as const).map((round): PersistedRoundRecord => {
			const category = round === 1 ? match.round1Category : match.round2Category;
			const prompt = round === 1 ? match.round1Prompt : match.round2Prompt;
			const row = resultRows.find((item) => item.round === round) ?? null;
			if (!row) return { round, category, prompt, result: null };
			if (
				(row.guessed !== 0 && row.guessed !== 1) ||
				!Number.isInteger(row.time_ms) ||
				row.time_ms < 0 ||
				!Number.isInteger(row.attempts) ||
				row.attempts < 0 ||
				typeof row.resolved_at !== 'number'
			) {
				throw new Error('Invalid persisted round result');
			}
			const result: PersistedRoundResult = {
				matchId,
				round,
				category: row.category,
				prompt: row.prompt,
				guessed: row.guessed === 1,
				timeMs: row.time_ms,
				attempts: row.attempts,
				resolvedAt: row.resolved_at
			};
			return { round, category, prompt, result };
		}) as [PersistedRoundRecord, PersistedRoundRecord];

		return { match, participants, strokes, rounds };
	}

	private writeMatch(match: PersistedMatch): void {
		const result = this.db
			.query(
				`UPDATE matches SET
					status = ?, phase = ?, round = ?, round1_category = ?, round2_category = ?,
					round1_prompt = ?, round2_prompt = ?, phase_started_at = ?, phase_deadline = ?,
					updated_at = ?, completed_at = ?, abandoned_at = ?, abandoned_reason = ?
				 WHERE id = ?`
			)
			.run(
				match.status,
				match.phase,
				match.round,
				match.round1Category,
				match.round2Category,
				match.round1Prompt,
				match.round2Prompt,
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

	private writeRoles(matchId: MatchId, roles: readonly ParticipantRoleRecord[]): void {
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
	origin: string;
	phase: string;
	round: number;
	round1_category: string;
	round2_category: string;
	round1_prompt: string;
	round2_prompt: string;
	phase_started_at: number | null;
	phase_deadline: number | null;
	created_at: number;
	updated_at: number;
	completed_at: number | null;
	abandoned_at: number | null;
	abandoned_reason: string | null;
}

function parseMatchRow(matchRow: MatchRow): PersistedMatch {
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
	if (matchRow.origin !== 'queue' && matchRow.origin !== 'invite' && matchRow.origin !== 'rematch') {
		throw new Error('Invalid persisted match origin');
	}
	if (matchRow.round !== 1 && matchRow.round !== 2) {
		throw new Error('Invalid persisted round');
	}
	if (
		matchRow.abandoned_reason !== null &&
		!ABANDONED_REASONS.includes(matchRow.abandoned_reason as AbandonedReason)
	) {
		throw new Error('Invalid persisted abandoned reason');
	}
	for (const value of [
		matchRow.round1_category,
		matchRow.round2_category,
		matchRow.round1_prompt,
		matchRow.round2_prompt
	]) {
		if (typeof value !== 'string' || value.length === 0) {
			throw new Error('Invalid persisted match labels');
		}
	}
	return {
		id: matchRow.id as MatchId,
		status: matchRow.status as MatchStatus,
		origin: matchRow.origin as MatchOrigin,
		phase: matchRow.phase as GamePhase,
		round: matchRow.round as RoundNumber,
		round1Category: matchRow.round1_category,
		round2Category: matchRow.round2_category,
		round1Prompt: matchRow.round1_prompt,
		round2Prompt: matchRow.round2_prompt,
		phaseStartedAt: matchRow.phase_started_at,
		phaseDeadline: matchRow.phase_deadline,
		createdAt: matchRow.created_at,
		updatedAt: matchRow.updated_at,
		completedAt: matchRow.completed_at,
		abandonedAt: matchRow.abandoned_at,
		abandonedReason: matchRow.abandoned_reason as AbandonedReason | null
	};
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
	prompt: string;
	guessed: number;
	time_ms: number;
	attempts: number;
	resolved_at: number;
}

export function openMatchStore(path: string = resolveDatabasePath()): MatchStore {
	return new SqliteMatchStore(path);
}
