import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { parseClipPayload } from '../../../../src/lib/clip';
import { normalizeAnswer } from '../../../../src/lib/normalize';

type Role = 'Scribbler' | 'Finisher';
type Outcome = 'correct' | 'incorrect' | 'no_label' | 'no_bet';

interface ContextEvidence {
	alias: string;
	token: string;
	tokenHash: string;
	roleRound1: Role;
	roleRound2?: Role;
}

interface RoundEvidence {
	category: string;
	label: string;
	guess: string | null;
	outcome: Outcome;
}

export interface BrowserState {
	match1: {
		id: string;
		clipId: string;
		contexts: { a: ContextEvidence; b: ContextEvidence };
		round1: RoundEvidence;
		round2: RoundEvidence;
		expectedStrokes: {
			round1: { scribble: number; finish: number };
			round2: { scribble: number; finish: number };
		};
	};
	match2: {
		id: string;
		contexts: { a: ContextEvidence; b: ContextEvidence };
		round1: RoundEvidence;
	};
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
	match_id: string;
	player_id: string;
	alias: string;
	role: 'A' | 'B';
	token_hash: string;
	joined_at: number;
}

interface StrokeRow {
	match_id: string;
	stroke_id: string;
	round: number;
	kind: 'scribble' | 'finish';
	player_id: string;
	started_at: number;
	updated_at: number;
	ended_at: number | null;
}

interface RoundResultRow {
	match_id: string;
	round: number;
	category: string;
	label_player_id: string | null;
	label_text: string | null;
	label_normalized: string | null;
	label_submitted_at: number | null;
	bet_player_id: string | null;
	outcome: Outcome | null;
	resolved_at: number | null;
}

interface BetRow {
	match_id: string;
	round: number;
	player_id: string;
	guess_text: string | null;
	guess_normalized: string | null;
	outcome: Outcome | null;
	submitted_at: number | null;
	resolved_at: number | null;
}

interface ClipRow {
	id: string;
	match_id: string;
	payload_json: string;
	created_at: number;
}

function fail(message: string): never {
	throw new Error(`DB verification failed: ${message}`);
}

function check(condition: unknown, message: string): asserts condition {
	if (!condition) fail(message);
}

function roleToParticipantRole(role: Role): 'A' | 'B' {
	return role === 'Scribbler' ? 'A' : 'B';
}

function expectedRoleFor(role: Role | undefined, label: string): 'A' | 'B' {
	check(role === 'Scribbler' || role === 'Finisher', `${label} has an unknown round role`);
	return roleToParticipantRole(role);
}

export function checkDatabaseEvidence(dbPath: string, statePath: string): string[] {
	const state = JSON.parse(readFileSync(statePath, 'utf8')) as BrowserState;
	const db = new Database(dbPath, { readonly: true });
	const notes: string[] = [];
	try {
		const integrity = db.query('PRAGMA integrity_check').all() as Array<{
			integrity_check: string;
		}>;
		check(
			integrity.length === 1 && integrity[0]?.integrity_check === 'ok',
			`integrity_check returned ${JSON.stringify(integrity)}`
		);
		const journalMode = db.query('PRAGMA journal_mode').get() as { journal_mode: string };
		check(
			journalMode.journal_mode.toLowerCase() === 'wal',
			`expected WAL journal mode, got ${journalMode.journal_mode}`
		);
		const fkViolations = db.query('PRAGMA foreign_key_check').all();
		check(fkViolations.length === 0, `foreign_key_check reported ${fkViolations.length} rows`);
		const strokeFks = db.query('PRAGMA foreign_key_list(strokes)').all();
		const roundResultFks = db.query('PRAGMA foreign_key_list(round_results)').all();
		check(strokeFks.length >= 2, 'strokes foreign keys are not declared in the schema');
		check(
			roundResultFks.length >= 2,
			'round_results foreign keys are not declared in the schema'
		);
		notes.push('integrity ok, WAL journal mode, foreign keys clean and declared');
		notes.push(
			'busy_timeout is a per-connection pragma and is not persisted; server/db.ts sets 5000 ms on open'
		);

		// First match: completed match, participants, strokes, labels/bets, results.
		const match1 = db
			.query('SELECT * FROM matches WHERE id = ?')
			.get(state.match1.id) as MatchRow | null;
		check(match1 !== null, `first match ${state.match1.id} is missing`);
		check(match1.status === 'complete', `first match status is ${match1.status}, expected complete`);
		check(match1.phase === 'complete', `first match phase is ${match1.phase}, expected complete`);
		check(match1.round === 2, `first match round is ${match1.round}, expected 2`);
		check(
			match1.round1_category.toLowerCase() === state.match1.round1.category,
			`first match round1_category ${match1.round1_category} != ${state.match1.round1.category}`
		);
		check(
			match1.round2_category.toLowerCase() === state.match1.round2.category,
			`first match round2_category ${match1.round2_category} != ${state.match1.round2.category}`
		);
		check(
			state.match1.round1.category !== state.match1.round2.category,
			'match categories should differ between rounds'
		);
		check(typeof match1.created_at === 'number', 'first match created_at is missing');
		check(typeof match1.updated_at === 'number', 'first match updated_at is missing');
		check(typeof match1.completed_at === 'number', 'first match completed_at is missing');
		check(
			match1.created_at <= match1.completed_at && match1.completed_at <= match1.updated_at,
			'first match timestamps are out of order'
		);
		check(match1.abandoned_at === null, 'first match should not be abandoned');
		check(match1.abandoned_reason === null, 'first match should have no abandoned reason');
		check(match1.phase_deadline === null, 'first match should have no deadline at complete');
		check(
			typeof match1.round1_scribbler_id === 'string' && match1.round1_scribbler_id.length > 0,
			'first match round1_scribbler_id is missing'
		);
		check(
			match1.round1_scribble_revealed === 1 && match1.round2_scribble_revealed === 1,
			'first match scribbles should be revealed at complete'
		);

		const participants1 = db
			.query('SELECT * FROM participants WHERE match_id = ?')
			.all(state.match1.id) as ParticipantRow[];
		check(
			participants1.length === 2,
			`first match has ${participants1.length} participants, expected 2`
		);
		const byAlias1 = new Map(participants1.map((row) => [row.alias, row]));
		check(byAlias1.size === 2, 'first match participant aliases are not distinct');
		for (const [key, context] of Object.entries(state.match1.contexts)) {
			const participant = byAlias1.get(context.alias);
			check(participant !== undefined, `first match participant alias ${context.alias} missing`);
			const expectedRole = expectedRoleFor(context.roleRound2, `match1 ${key}`);
			check(
				participant.role === expectedRole,
				`first match participant ${context.alias} role ${participant.role} != ${expectedRole}`
			);
			check(
				/^[0-9a-f]{64}$/.test(participant.token_hash),
				`participant ${context.alias} token_hash is not 64 hex characters`
			);
			check(
				participant.token_hash !== context.token,
				`participant ${context.alias} stored the raw token`
			);
			check(
				participant.token_hash === context.tokenHash,
				`participant ${context.alias} token_hash does not match SHA-256 of the browser token`
			);
			check(
				participant.joined_at === match1.created_at,
				`participant ${context.alias} joined_at does not match match created_at`
			);
		}

		check(
			participants1.some((row) => row.player_id === match1.round1_scribbler_id),
			'first match round1 scribbler is not a participant'
		);

		const aliasByContext1 = {
			a: state.match1.contexts.a.alias,
			b: state.match1.contexts.b.alias
		};
		function participantForRole(role: Role, round: 1 | 2): ParticipantRow {
			const roleKey = round === 1 ? 'roleRound1' : 'roleRound2';
			const key = (['a', 'b'] as const).find(
				(candidate) => state.match1.contexts[candidate][roleKey] === role
			);
			check(key !== undefined, `match1 has no ${role} in round ${round}`);
			const participant = byAlias1.get(aliasByContext1[key]);
			check(participant !== undefined, `match1 ${role} participant missing`);
			return participant;
		}

		const roundResults1 = db
			.query('SELECT * FROM round_results WHERE match_id = ? ORDER BY round')
			.all(state.match1.id) as RoundResultRow[];
		check(
			roundResults1.length === 2,
			`first match has ${roundResults1.length} round_results, expected 2`
		);
		const bets1 = db
			.query('SELECT * FROM bets WHERE match_id = ? ORDER BY round')
			.all(state.match1.id) as BetRow[];
		check(bets1.length === 2, `first match has ${bets1.length} bets rows, expected 2`);

		const roundEvidence1 = [state.match1.round1, state.match1.round2] as const;
		for (const round of [1, 2] as const) {
			const evidence = roundEvidence1[round - 1];
			const result = roundResults1.find((row) => row.round === round);
			check(result !== undefined, `first match round_results round ${round} missing`);
			const labelPlayer = participantForRole('Finisher', round);
			const betPlayer = participantForRole('Scribbler', round);
			check(
				result.category.toLowerCase() === evidence.category,
				`first match round ${round} result category ${result.category} != ${evidence.category}`
			);
			check(
				result.label_player_id === labelPlayer.player_id,
				`first match round ${round} label_player_id mismatch`
			);
			check(
				result.label_text === evidence.label,
				`first match round ${round} label_text ${result.label_text} != ${evidence.label}`
			);
			check(
				result.label_normalized === normalizeAnswer(evidence.label),
				`first match round ${round} label_normalized ${result.label_normalized} != ${normalizeAnswer(evidence.label)}`
			);
			check(
				result.bet_player_id === betPlayer.player_id,
				`first match round ${round} bet_player_id mismatch`
			);
			check(
				result.outcome === evidence.outcome,
				`first match round ${round} outcome ${result.outcome} != ${evidence.outcome}`
			);
			check(
				typeof result.label_submitted_at === 'number' &&
					result.label_submitted_at >= match1.created_at &&
					typeof result.resolved_at === 'number' &&
					result.resolved_at >= result.label_submitted_at &&
					result.resolved_at <= match1.completed_at,
				`first match round ${round} result timestamps are invalid`
			);

			const bet = bets1.find((row) => row.round === round);
			check(bet !== undefined, `first match bets round ${round} missing`);
			check(
				bet.player_id === betPlayer.player_id,
				`first match round ${round} bet player_id mismatch`
			);
			check(
				bet.guess_text === evidence.guess,
				`first match round ${round} guess_text ${bet.guess_text} != ${evidence.guess}`
			);
			check(
				typeof evidence.guess === 'string' &&
					bet.guess_normalized === normalizeAnswer(evidence.guess),
				`first match round ${round} guess_normalized mismatch`
			);
			check(
				bet.outcome === evidence.outcome,
				`first match round ${round} bet outcome ${bet.outcome} != ${evidence.outcome}`
			);
			check(
				typeof bet.submitted_at === 'number' &&
					bet.submitted_at >= match1.created_at &&
					bet.submitted_at <= result.resolved_at,
				`first match round ${round} bet submitted_at invalid`
			);
			check(
				bet.resolved_at === result.resolved_at,
				`first match round ${round} bet resolved_at does not match round_results`
			);
		}
		const round1Result = roundResults1[0];
		const round2Result = roundResults1[1];
		check(
			round1Result !== undefined &&
				round2Result !== undefined &&
				round1Result.resolved_at !== null &&
				round2Result.resolved_at !== null &&
				round1Result.resolved_at <= round2Result.resolved_at &&
				round2Result.resolved_at <= match1.completed_at,
			'first match round result resolution order is invalid'
		);

		const strokes1 = db
			.query('SELECT * FROM strokes WHERE match_id = ? ORDER BY round, started_at')
			.all(state.match1.id) as StrokeRow[];
		const batchRows = db
			.query('SELECT stroke_id, points_json FROM stroke_batches WHERE match_id = ? ORDER BY stroke_id, seq')
			.all(state.match1.id) as Array<{ stroke_id: string; points_json: string }>;
		const pointsByStroke = new Map<string, unknown[]>();
		for (const batch of batchRows) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(batch.points_json);
			} catch {
				fail(`stroke ${batch.stroke_id} points_json is not valid JSON`);
			}
			if (!Array.isArray(parsed)) fail(`stroke ${batch.stroke_id} batch points_json is not an array`);
			const existing = pointsByStroke.get(batch.stroke_id);
			if (existing) existing.push(...(parsed as unknown[]));
			else pointsByStroke.set(batch.stroke_id, [...(parsed as unknown[])]);
		}
		for (const round of [1, 2] as const) {
			const expectedCounts = state.match1.expectedStrokes[`round${round}`];
			const roundStrokes = strokes1.filter((row) => row.round === round);
			const scribbleStrokes = roundStrokes.filter((row) => row.kind === 'scribble');
			const finishStrokes = roundStrokes.filter((row) => row.kind === 'finish');
			check(
				scribbleStrokes.length === expectedCounts.scribble,
				`first match round ${round} has ${scribbleStrokes.length} scribble strokes, expected ${expectedCounts.scribble}`
			);
			check(
				finishStrokes.length === expectedCounts.finish,
				`first match round ${round} has ${finishStrokes.length} finish strokes, expected ${expectedCounts.finish}`
			);
			const scribbler = participantForRole('Scribbler', round);
			const finisher = participantForRole('Finisher', round);
			for (const stroke of roundStrokes) {
				const expectedPlayer = stroke.kind === 'scribble' ? scribbler : finisher;
				check(
					stroke.player_id === expectedPlayer.player_id,
					`first match round ${round} ${stroke.kind} stroke player ${stroke.player_id} != ${expectedPlayer.player_id}`
				);
				const points = pointsByStroke.get(stroke.stroke_id) ?? [];
				check(Array.isArray(points) && points.length > 0, `stroke ${stroke.stroke_id} has no points`);
				check(points.length <= 5000, `stroke ${stroke.stroke_id} exceeds per-stroke point limit`);
				let previousT = -1;
				for (const point of points as Array<{ x: number; y: number; t: number }>) {
					check(
						typeof point === 'object' &&
							point !== null &&
							Number.isFinite(point.x) &&
							Number.isFinite(point.y) &&
							Number.isInteger(point.t),
						`stroke ${stroke.stroke_id} has an invalid point`
					);
					check(
						point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1,
						`stroke ${stroke.stroke_id} point outside normalized range`
					);
					check(
						Math.round(point.x * 10000) / 10000 === point.x &&
							Math.round(point.y * 10000) / 10000 === point.y,
						`stroke ${stroke.stroke_id} point is not rounded to 4 decimals`
					);
					check(
						point.t >= previousT &&
							point.t >= 0 &&
							point.t <= (stroke.kind === 'scribble' ? 15_000 : 45_000),
						`stroke ${stroke.stroke_id} point timestamp is invalid`
					);
					previousT = point.t;
				}
				check(
					Number.isInteger(stroke.started_at) &&
						Number.isInteger(stroke.updated_at) &&
						stroke.ended_at !== null &&
						Number.isInteger(stroke.ended_at) &&
						stroke.started_at >= match1.created_at &&
						stroke.started_at <= stroke.updated_at &&
						stroke.updated_at <= stroke.ended_at &&
						stroke.ended_at <= match1.completed_at,
					`stroke ${stroke.stroke_id} server timestamps are invalid`
				);
			}
		}
		const clipRows = db
			.query('SELECT * FROM clips WHERE match_id = ?')
			.all(state.match1.id) as ClipRow[];
		check(clipRows.length === 1, `first match has ${clipRows.length} clips, expected 1`);
		const clipRow = clipRows[0]!;
		check(clipRow.id === state.match1.clipId, 'first match clip id does not match browser state');
		check(clipRow.match_id === state.match1.id, 'first match clip match_id mismatch');
		check(
			clipRow.created_at === match1.completed_at,
			'first match clip created_at does not match completed_at'
		);
		const clip = parseClipPayload(clipRow.payload_json);
		check(clip !== null, 'first match clip payload is invalid');
		check(clip.version === 1, `first match clip version is ${clip.version}, expected 1`);
		check(clip.rounds.length === 2, `first match clip has ${clip.rounds.length} rounds, expected 2`);
		for (const round of [1, 2] as const) {
			const clipRound = clip.rounds[round - 1]!;
			const evidence = roundEvidence1[round - 1]!;
			const scribbler = participantForRole('Scribbler', round);
			const finisher = participantForRole('Finisher', round);
			check(clipRound.round === round, `first match clip round ${round} mismatch`);
			check(
				clipRound.scribblerAlias === scribbler.alias,
				`first match clip round ${round} scribbler alias mismatch`
			);
			check(
				clipRound.finisherAlias === finisher.alias,
				`first match clip round ${round} finisher alias mismatch`
			);
			check(
				clipRound.durations.scribbleMs > 0 && clipRound.durations.drawMs > 0,
				`first match clip round ${round} durations are invalid`
			);
			check(clipRound.result.round === round, `first match clip round ${round} result round mismatch`);
			check(
				clipRound.result.category.toLowerCase() === evidence.category,
				`first match clip round ${round} category mismatch`
			);
			check(
				clipRound.result.label === evidence.label,
				`first match clip round ${round} label mismatch`
			);
			check(
				clipRound.result.guess === evidence.guess,
				`first match clip round ${round} guess mismatch`
			);
			check(
				clipRound.result.outcome === evidence.outcome,
				`first match clip round ${round} outcome mismatch`
			);
			const roundStrokes = strokes1.filter((row) => row.round === round);
			const expectedCounts = state.match1.expectedStrokes[`round${round}`];
			check(
				clipRound.strokes.length === roundStrokes.length,
				`first match clip round ${round} stroke count mismatch`
			);
			check(
				clipRound.strokes.filter((stroke) => stroke.kind === 'scribble').length ===
					expectedCounts.scribble,
				`first match clip round ${round} scribble stroke count mismatch`
			);
			check(
				clipRound.strokes.filter((stroke) => stroke.kind === 'finish').length ===
					expectedCounts.finish,
				`first match clip round ${round} finish stroke count mismatch`
			);
		}
		for (const secret of [
			state.match1.id,
			...participants1.map((participant) => participant.player_id),
			...participants1.map((participant) => participant.token_hash),
			...Object.values(state.match1.contexts).map((context) => context.token)
		]) {
			check(
				!clipRow.payload_json.includes(secret),
				'first match clip payload leaks a private identifier'
			);
		}
		notes.push(
			`first match complete: 2 participants, ${strokes1.length} strokes, 2 round_results, 2 bets`
		);
		notes.push(`first match clip ${clipRow.id} verified for both rounds with no private identifiers`);

		// Second match: created by Play again, preserved alongside the first match.
		const matches = db.query('SELECT id, status, phase FROM matches ORDER BY created_at').all() as Array<{
			id: string;
			status: string;
			phase: string;
		}>;
		check(matches.length >= 2, `expected at least 2 matches, found ${matches.length}`);
		check(
			matches.some((row) => row.id === state.match1.id && row.status === 'complete'),
			'first match row disappeared after Play again'
		);
		const match2 = db
			.query('SELECT * FROM matches WHERE id = ?')
			.get(state.match2.id) as MatchRow | null;
		check(match2 !== null, `second match ${state.match2.id} is missing`);
		check(match2.id !== match1.id, 'second match reused the first match id');
		check(
			match2.status === 'active' || match2.status === 'abandoned',
			`second match status is ${match2.status}, expected active or abandoned`
		);
		if (match2.status === 'active') {
			check(
				['round1_reveal', 'round2_scribble', 'round2_draw'].includes(match2.phase),
				`second match phase is ${match2.phase}, expected round1_reveal, round2_scribble, or round2_draw`
			);
			check(
				match2.round === (match2.phase === 'round1_reveal' ? 1 : 2),
				`second match round ${match2.round} does not match phase ${match2.phase}`
			);
			check(
				typeof match2.phase_deadline === 'number' &&
					typeof match2.phase_started_at === 'number' &&
					match2.phase_deadline > match2.phase_started_at,
				'second match phase deadline is missing'
			);
			check(match2.abandoned_at === null, 'active second match should not have abandoned_at');
		} else {
			check(match2.phase === 'abandoned', `second match phase is ${match2.phase}`);
			check(
				match2.abandoned_reason === 'disconnect',
				`second match abandoned reason is ${match2.abandoned_reason}, expected disconnect`
			);
			check(
				typeof match2.abandoned_at === 'number',
				'second match abandoned_at is missing'
			);
			check(match2.round === 1 || match2.round === 2, `second match round ${match2.round} invalid`);
		}
		check(
			match2.round1_category.toLowerCase() === state.match2.round1.category,
			`second match round1_category ${match2.round1_category} != ${state.match2.round1.category}`
		);
		check(
			match2.round2_category.length > 0 && match2.round2_category !== match2.round1_category,
			'second match round2_category is missing or equals round1_category'
		);
		check(match2.completed_at === null, 'second match should not be completed');
		check(
			match2.created_at > match1.created_at,
			'second match created_at is not after the first match'
		);

		const participants2 = db
			.query('SELECT * FROM participants WHERE match_id = ?')
			.all(state.match2.id) as ParticipantRow[];
		check(
			participants2.length === 2,
			`second match has ${participants2.length} participants, expected 2`
		);
		const byAlias2 = new Map(participants2.map((row) => [row.alias, row]));
		check(byAlias2.size === 2, 'second match participant aliases are not distinct');
		for (const [key, context] of Object.entries(state.match2.contexts)) {
			const participant = byAlias2.get(context.alias);
			check(participant !== undefined, `second match participant alias ${context.alias} missing`);
			const round1Role = expectedRoleFor(context.roleRound1, `match2 ${key}`);
			const expectedRole: 'A' | 'B' =
				match2.round === 2 ? (round1Role === 'A' ? 'B' : 'A') : round1Role;
			check(
				participant.role === expectedRole,
				`second match participant ${context.alias} role ${participant.role} != ${expectedRole}`
			);
			check(
				/^[0-9a-f]{64}$/.test(participant.token_hash),
				`second match participant ${context.alias} token_hash is not 64 hex characters`
			);
			check(
				participant.token_hash !== context.token &&
					participant.token_hash === context.tokenHash,
				`second match participant ${context.alias} token_hash mismatch`
			);
			check(
				participant.joined_at === match2.created_at,
				`second match participant ${context.alias} joined_at mismatch`
			);
		}

		const aliasByContext2 = {
			a: state.match2.contexts.a.alias,
			b: state.match2.contexts.b.alias
		};
		const scribbler2 = byAlias2.get(
			aliasByContext2[
				state.match2.contexts.a.roleRound1 === 'Scribbler' ? 'a' : 'b'
			]
		);
		const finisher2 = byAlias2.get(
			aliasByContext2[
				state.match2.contexts.a.roleRound1 === 'Finisher' ? 'a' : 'b'
			]
		);
		check(scribbler2 !== undefined && finisher2 !== undefined, 'second match role mapping failed');

		const roundResults2 = db
			.query('SELECT * FROM round_results WHERE match_id = ? ORDER BY round')
			.all(state.match2.id) as RoundResultRow[];
		check(
			roundResults2.length === 1,
			`second match has ${roundResults2.length} round_results, expected 1`
		);
		const result2 = roundResults2[0];
		check(result2 !== undefined && result2.round === 1, 'second match round_results round 1 missing');
		check(
			result2.category.toLowerCase() === state.match2.round1.category,
			`second match result category ${result2.category} != ${state.match2.round1.category}`
		);
		check(
			result2.label_player_id === finisher2.player_id,
			'second match label_player_id mismatch'
		);
		check(
			result2.label_text === state.match2.round1.label,
			`second match label_text ${result2.label_text} != ${state.match2.round1.label}`
		);
		check(
			result2.label_normalized === normalizeAnswer(state.match2.round1.label),
			'second match label_normalized mismatch'
		);
		check(typeof result2.label_submitted_at === 'number', 'second match label_submitted_at missing');
		check(
			result2.bet_player_id === scribbler2.player_id,
			'second match bet_player_id mismatch'
		);
		check(result2.outcome === 'no_bet', `second match outcome ${result2.outcome} != no_bet`);
		check(
			typeof result2.resolved_at === 'number' &&
				result2.resolved_at > result2.label_submitted_at! &&
				result2.resolved_at <= match2.updated_at &&
				(match2.status === 'active' && match2.phase === 'round1_reveal'
					? result2.resolved_at === match2.phase_started_at
					: match2.status === 'abandoned'
						? result2.resolved_at <= match2.abandoned_at!
						: true),
			'second match resolved_at is invalid'
		);

		const bets2 = db
			.query('SELECT * FROM bets WHERE match_id = ? ORDER BY round')
			.all(state.match2.id) as BetRow[];
		check(bets2.length === 1, `second match has ${bets2.length} bets rows, expected 1`);
		const bet2 = bets2[0];
		check(bet2 !== undefined && bet2.round === 1, 'second match bets round 1 missing');
		check(bet2.player_id === scribbler2.player_id, 'second match bet player_id mismatch');
		check(bet2.guess_text === null, 'second match bet guess_text should be NULL');
		check(bet2.guess_normalized === null, 'second match bet guess_normalized should be NULL');
		check(bet2.outcome === 'no_bet', `second match bet outcome ${bet2.outcome} != no_bet`);
		check(bet2.submitted_at === null, 'second match bet submitted_at should be NULL');
		check(
			bet2.resolved_at === result2.resolved_at,
			'second match bet resolved_at does not match round_results'
		);

		const strokes2 = db
			.query('SELECT * FROM strokes WHERE match_id = ?')
			.all(state.match2.id) as StrokeRow[];
		check(strokes2.length === 0, `second match has ${strokes2.length} strokes, expected 0`);

		const firstMatchCounts = {
			participants: participants1.length,
			strokes: strokes1.length,
			roundResults: roundResults1.length,
			bets: bets1.length
		};
		check(
			firstMatchCounts.participants === 2 &&
				firstMatchCounts.strokes > 0 &&
				firstMatchCounts.roundResults === 2 &&
				firstMatchCounts.bets === 2,
			'first match related rows are incomplete after Play again'
		);
		notes.push(
			`second match pending (${match2.status}/${match2.phase}, round ${match2.round}): label stored, no_bet round_result and NULL-guess bet consistent; first match rows preserved`
		);
		return notes;
	} finally {
		db.close();
	}
}

if (import.meta.main) {
	const [dbPath, statePath] = process.argv.slice(2);
	if (!dbPath || !statePath) {
		console.error('Usage: bun check-db.ts <evidence-db-path> <browser-state-json>');
		process.exit(2);
	}
	try {
		const notes = checkDatabaseEvidence(dbPath, statePath);
		console.log(JSON.stringify({ ok: true, notes }, null, 2));
		process.exit(0);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
