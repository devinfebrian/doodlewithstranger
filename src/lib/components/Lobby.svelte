<script lang="ts">
	import type { GameSession } from '#lib/client/session.svelte.ts';

	interface Props {
		session: GameSession;
	}

	let { session }: Props = $props();

	let queued = $derived(session.snapshot?.self.queued ?? false);
	let online = $derived(session.status === 'online');
	let queueSize = $derived(session.snapshot?.self.queueSize ?? null);
</script>

<section class={['lobby', { searching: queued }]}>
	<div class={['lobby-art', { spinning: queued }]} aria-hidden="true">
		<svg class="mark" viewBox="0 0 220 220">
			<circle
				class="orbit"
				cx="110"
				cy="110"
				r="98"
				fill="var(--paper-bright)"
				stroke="var(--line)"
				stroke-width="2.5"
				stroke-dasharray="3 11"
			/>
			<path
				d="M48 136c-14-44 18-90 70-92 48-2 78 28 76 68-2 38-36 68-80 68-32 0-56-16-66-44Z"
				fill="var(--accent)"
				stroke="var(--ink)"
				stroke-width="7"
				stroke-linejoin="round"
			/>
			<path
				d="M64 124c20-6 38-22 48-44 10-20 30-30 54-26"
				fill="none"
				stroke="var(--paper-bright)"
				stroke-width="9"
				stroke-linecap="round"
			/>
			<path
				d="M96 158c24-2 44-16 54-38"
				fill="none"
				stroke="var(--ink)"
				stroke-width="8"
				stroke-linecap="round"
			/>
			<circle cx="168" cy="52" r="20" fill="var(--paper-bright)" stroke="var(--ink)" stroke-width="6" />
			<circle cx="168" cy="52" r="7" fill="var(--ink)" />
		</svg>
	</div>

	{#if queued}
		<p class="eyebrow">Searching</p>
		<h1 class="display lobby-title" data-testid="phase-title">Finding a player…</h1>
		<p class="lede">
			You are in the queue. As soon as another anonymous doodler shows up, the match begins.
		</p>
		{#if queueSize !== null && queueSize > 1}
			<p class="queue-note">{queueSize} players waiting</p>
		{/if}
		<button
			type="button"
			class="btn btn--ghost"
			data-testid="cancel-queue-button"
			disabled={!online}
			onclick={() => session.queueLeave()}
		>
			Cancel search
		</button>
	{:else}
		<p class="eyebrow">A two-player drawing game</p>
		<h1 class="display lobby-title" data-testid="phase-title">Scribble. Swap. Reveal.</h1>
		<p class="lede">
			One of you scribbles in secret, the other finishes the drawing, then you swap pens for round
			two.
		</p>
		<p class="fineprint" data-testid="anonymous-note">
			Anonymous players only. No names, no chat, no accounts — just strokes on paper.
		</p>
		<button
			type="button"
			class="btn btn--primary"
			data-testid="queue-button"
			disabled={!online}
			onclick={() => session.queueJoin()}
		>
			{online ? 'Find a player' : 'Connecting…'}
		</button>
		{#if !online}
			<p class="fineprint waiting">Waiting for the game server before you can queue.</p>
		{/if}
	{/if}
</section>

<style>
	.lobby {
		width: 100%;
		max-width: 560px;
		margin: 0 auto;
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		gap: 12px;
		padding: 8px 0 28px;
	}

	.lobby-art {
		width: clamp(132px, 36vw, 184px);
		filter: drop-shadow(6px 8px 0 rgba(28, 25, 22, 0.12));
	}

	.mark {
		width: 100%;
		height: auto;
	}

	.lobby-art.spinning .orbit {
		transform-origin: 110px 110px;
		animation: orbit 16s linear infinite;
	}

	@keyframes orbit {
		to {
			transform: rotate(360deg);
		}
	}

	.lobby-title {
		font-size: clamp(2.05rem, 8.6vw, 3rem);
	}

	.lede {
		max-width: 38ch;
		font-size: 1rem;
		color: var(--ink-soft);
	}

	.queue-note {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.waiting {
		color: var(--accent-deep);
	}
</style>
