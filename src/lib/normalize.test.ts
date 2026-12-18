import { describe, expect, it } from 'vitest';
import { answersMatch, normalizeAnswer } from './normalize';

describe('answer normalization', () => {
	it('matches case, surrounding whitespace, outer punctuation, and collapsed internal whitespace', () => {
		expect(answersMatch(' Cat ', 'cat')).toBe(true);
		expect(answersMatch('ice   cream', 'ICE CREAM')).toBe(true);
		expect(answersMatch('\t“Ice\nCream!” ', 'ice cream')).toBe(true);
		expect(answersMatch('ＣＡＴ', 'cat')).toBe(true);
		expect(answersMatch('  (cat)...  ', 'cat')).toBe(true);
	});

	it('keeps plurals and internal punctuation distinct', () => {
		expect(answersMatch('cats', 'cat')).toBe(false);
		expect(answersMatch('ice-cream', 'ice cream')).toBe(false);
		expect(answersMatch("cat's", 'cats')).toBe(false);
		expect(answersMatch('ice cream', 'ice cream')).toBe(true);
	});

	it('normalizes raw text deterministically', () => {
		expect(normalizeAnswer('  Ice    Cream  ')).toBe('ice cream');
		expect(normalizeAnswer('...cat...')).toBe('cat');
		expect(normalizeAnswer('cat! dog')).toBe('cat! dog');
		expect(normalizeAnswer('   !!!   ')).toBe('');
	});
});
