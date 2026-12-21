import { answersMatch, normalizeAnswer } from '../src/lib/normalize';
import {
	MAX_BET_LENGTH,
	MAX_LABEL_LENGTH,
	MAX_SUBMISSION_RAW_LENGTH,
	type PlayerId,
	type RoundNumber,
	type RoundOutcome,
	type RoundResultView
} from '../src/lib/protocol';

export type SubmissionKind = 'label' | 'bet';

export interface SubmissionState {
	playerId: PlayerId;
	text: string;
	normalized: string;
	submittedAt: number;
}

export interface ValidSubmission {
	text: string;
	normalized: string;
}

export function validateSubmission(kind: SubmissionKind, rawText: string): ValidSubmission | null {
	const maxLength = kind === 'label' ? MAX_LABEL_LENGTH : MAX_BET_LENGTH;
	const text = rawText.trim();
	if (rawText.length > MAX_SUBMISSION_RAW_LENGTH || text.length < 1 || text.length > maxLength) {
		return null;
	}
	const normalized = normalizeAnswer(text);
	if (normalized.length === 0) return null;
	return { text, normalized };
}

export function resolveOutcome(
	label: SubmissionState | null,
	bet: SubmissionState | null
): RoundOutcome {
	if (label === null) return 'no_label';
	if (bet === null) return 'no_bet';
	return answersMatch(label.text, bet.text) ? 'correct' : 'incorrect';
}

export function toRoundResultView(
	round: RoundNumber,
	category: string,
	label: SubmissionState | null,
	bet: SubmissionState | null,
	outcome: RoundOutcome
): RoundResultView {
	return {
		round,
		category,
		label: label?.text ?? null,
		guess: bet?.text ?? null,
		outcome
	};
}
