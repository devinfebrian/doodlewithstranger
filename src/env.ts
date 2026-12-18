import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_GAME_WS_URL: {
		public: true,
		schema: (value) => {
			if (value === undefined || value === '') return undefined;
			const url = new URL(value);
			if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
				throw new Error('PUBLIC_GAME_WS_URL must use ws:// or wss://');
			}
			return value;
		},
		description: 'WebSocket endpoint for the Doodle game server'
	}
});
