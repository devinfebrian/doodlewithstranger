import type { RoundOutcome } from './protocol';

export const OUTCOME_TEXT: Record<RoundOutcome, string> = {
	correct: 'Correct — the guess matched the label.',
	incorrect: 'Incorrect — the guess did not match the label.',
	no_label: 'No label submitted in time.',
	no_bet: 'No bet placed.'
};
