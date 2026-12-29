<script lang="ts">
	import { GameSession, type ConnectionStatus } from '#lib/client/session.svelte.ts';
	import Lobby from './Lobby.svelte';
	import Stage from './Stage.svelte';

	interface Props {
		inviteRoomId?: string | null;
	}

	let { inviteRoomId = null }: Props = $props();

	const CONNECTION_LABELS: Record<ConnectionStatus, string> = {
		connecting: 'Connecting',
		online: 'Online',
		reconnecting: 'Reconnecting',
		offline: 'Offline'
	};

	let session = $state<GameSession | null>(null);

	$effect(() => {
		const created = new GameSession({ inviteRoomId });
		session = created;
		return () => {
			created.destroy();
		};
	});

	let match = $derived(session?.match ?? null);
	let phase = $derived(match?.phase ?? 'idle');
	let connection = $derived(session?.status ?? 'connecting');
	let connectionLabel = $derived(CONNECTION_LABELS[connection]);
</script>

<main
	class="game"
	data-testid="game"
	data-phase={phase}
	data-connection={connection}
	data-match-id={match?.id ?? ''}
>
	<header class="masthead">
		<div class="brand">
			<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
				<path
					d="M4.5 20.5c3.5-10 9.5-14 14.5-11.5 5 2.5 2.5 11-2.5 12.5-4.5 1.5-6.5-4.5-.5-8 4-2.3 8.5-2 11.5 1.5"
					fill="none"
					stroke="currentColor"
					stroke-width="3.2"
					stroke-linecap="round"
				/>
				<circle cx="26.5" cy="7.5" r="4.5" fill="var(--accent)" stroke="var(--ink)" stroke-width="2" />
			</svg>
			<span class="brand-name">Doodle</span>
		</div>
		<div class="connection" data-testid="connection-status" data-state={connection}>
			<span class="connection-dot" aria-hidden="true"></span>
			<span>{connectionLabel}</span>
		</div>
	</header>

	<div class="content">
		{#if connection === 'reconnecting'}
			<div class="banner" role="status" data-testid="reconnecting-banner">
				<span class="banner-mark" aria-hidden="true"></span>
				Connection lost — reconnecting…
			</div>
		{/if}

		{#if session && session.fatalError}
			<section class="fatal" role="alert" data-testid="fatal-error">
				<p class="eyebrow">Cannot join</p>
				<h1 class="display fatal-title">Version mismatch</h1>
				<p class="fatal-body">{session.fatalError}</p>
			</section>
		{:else if session && match}
			<Stage {session} {match} />
		{:else if session}
			<Lobby {session} />
		{:else}
			<div class="boot" role="status">Warming up the pencils…</div>
		{/if}
	</div>

	{#if session?.serverError && !session.fatalError}
		<div class="toast" role="status" data-testid="server-error">{session.serverError}</div>
	{/if}
</main>

<style>
	.game {
		min-height: 100dvh;
		width: 100%;
		max-width: 1040px;
		margin: 0 auto;
		padding: 12px clamp(14px, 4vw, 36px) 22px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.masthead {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 2px 0;
	}

	.brand {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--ink);
	}

	.brand-mark {
		width: 30px;
		height: 30px;
		flex: none;
	}

	.brand-name {
		font-family: var(--font-display);
		font-size: 1.5rem;
		font-weight: 900;
		font-style: italic;
		letter-spacing: -0.02em;
	}

	.connection {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 5px 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper-bright);
		font-size: 0.7rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.connection-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--ink-mute);
	}

	.connection[data-state='online'] .connection-dot {
		background: var(--ok);
	}

	.connection[data-state='connecting'] .connection-dot,
	.connection[data-state='reconnecting'] .connection-dot {
		background: var(--accent);
		animation: pulse 1.1s ease-in-out infinite;
	}

	.connection[data-state='offline'] .connection-dot {
		background: var(--danger);
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.35;
		}
	}

	.content {
		flex: 1;
		width: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
	}

	.banner {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 7px 14px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fff3e6;
		font-size: 0.8rem;
		font-weight: 700;
		color: var(--ink);
		box-shadow: var(--shadow-ink);
	}

	.banner-mark {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--accent);
		animation: pulse 1.1s ease-in-out infinite;
	}

	.fatal {
		width: 100%;
		max-width: 480px;
		margin: 24px auto 0;
		padding: 26px 22px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		text-align: center;
		border: 3px solid var(--ink);
		border-radius: var(--radius-lg);
		background: var(--paper-bright);
		box-shadow: var(--shadow-ink);
	}

	.fatal-title {
		font-size: clamp(1.8rem, 7vw, 2.4rem);
	}

	.fatal-body {
		color: var(--ink-soft);
	}

	.boot {
		flex: 1;
		display: grid;
		place-items: center;
		color: var(--ink-mute);
		font-weight: 600;
	}

	.toast {
		position: fixed;
		left: 50%;
		bottom: 18px;
		transform: translateX(-50%);
		max-width: min(92vw, 420px);
		padding: 10px 16px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--ink);
		color: var(--paper-bright);
		font-size: 0.85rem;
		font-weight: 600;
		text-align: center;
		box-shadow: var(--shadow-soft);
		pointer-events: none;
		z-index: 20;
	}
</style>
