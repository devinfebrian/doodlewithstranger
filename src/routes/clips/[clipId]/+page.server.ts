import { error } from '@sveltejs/kit';
import { openClipReader } from '../../../../server/db';

export function load({ params }: { params: { clipId: string } }) {
	const clip = openClipReader().readClip(params.clipId);
	if (clip === null) throw error(404, 'Clip not found');
	return { clip };
}
