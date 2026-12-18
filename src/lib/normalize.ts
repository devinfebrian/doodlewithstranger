const EDGE_PUNCTUATION = /^[\p{P}\s]+|[\p{P}\s]+$/gu;
const WHITESPACE = /\s+/gu;

export function normalizeAnswer(value: string): string {
	const folded = value.normalize('NFKC').toLowerCase().normalize('NFKC');
	const collapsed = folded.replace(WHITESPACE, ' ').trim();
	return collapsed.replace(EDGE_PUNCTUATION, '').trim();
}

export function answersMatch(first: string, second: string): boolean {
	return normalizeAnswer(first) === normalizeAnswer(second);
}
