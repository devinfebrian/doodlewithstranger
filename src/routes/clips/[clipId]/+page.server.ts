import { error } from '@sveltejs/kit';
import { readClip } from '../../../../server/db';

export function load({ params }: { params: { clipId: string } }) {
	const clip = readClip(params.clipId);
	if (clip === null) throw error(404, 'Clip not found');
	return { clip };
}
