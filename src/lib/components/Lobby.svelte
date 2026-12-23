<script lang="ts">
	import type { GameSession } from '#lib/client/session.svelte.ts';

	interface Props {
		session: GameSession;
	}

	let { session }: Props = $props();

	let queued = $derived(session.snapshot?.self.queued ?? false);
	let inviteRoomId = $derived(session.snapshot?.self.inviteRoomId ?? null);
	let online = $derived(session.status === 'online');
	let queueSize = $derived(session.snapshot?.self.queueSize ?? null);
	let inviteLink = $state('');
	let copyStatus = $state('');

	$effect(() => {
		const id = inviteRoomId;
		if (id === null || typeof window === 'undefined') {
			inviteLink = '';
			return;
		}
		inviteLink = new URL(`/invite/${id}`, window.location.origin).href;
	});

	function isAbortError(error: unknown): boolean {
		return (
			(typeof DOMException !== 'undefined' &&
				error instanceof DOMException &&
				error.name === 'AbortError') ||
			(typeof error === 'object' &&
				error !== null &&
				'name' in error &&
				error.name === 'AbortError')
		);
	}

	async function copyInvite(): Promise<void> {
		copyStatus = '';
		if (!inviteLink) return;
		if (typeof navigator.clipboard?.writeText === 'function') {
			try {
				await navigator.clipboard.writeText(inviteLink);
				copyStatus = 'Link copied';
				return;
			} catch {
			}
		}
		if (typeof navigator.share === 'function') {
			try {
				await navigator.share({ title: 'Play Doodle with me', url: inviteLink });
				return;
			} catch (error) {
				if (isAbortError(error)) return;
			}
		}
		copyStatus = 'Could not copy — select the link and copy it manually.';
	}
</script>

<section class={['lobby', { searching: queued || inviteRoomId !== null }]}>
	<div class={['lobby-art', { spinning: queued || inviteRoomId !== null }]} aria-hidden="true">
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

	{#if session.roomUnavailable}
		<p class="eyebrow">Invite</p>
		<h1 class="display lobby-title" data-testid="room-unavailable">Room unavailable</h1>
		<p class="lede">This invite link is closed or already used. Start a new game instead.</p>
		<button
			type="button"
			class="btn btn--primary"
			data-testid="back-to-lobby-button"
			onclick={() => session.clearRoomUnavailable()}
		>
			Back to lobby
		</button>
	{:else if inviteRoomId !== null}
		<p class="eyebrow">Private room</p>
		<h1 class="display lobby-title" data-testid="phase-title">Waiting for your friend…</h1>
		<p class="lede">Send this link to one friend. The match starts as soon as they open it.</p>
		<p class="invite-link" data-testid="invite-link">{inviteLink}</p>
		<div class="lobby-actions">
			<button
				type="button"
				class="btn btn--primary"
				data-testid="copy-invite-button"
				onclick={() => void copyInvite()}
			>
				Copy invite link
			</button>
			<button
				type="button"
				class="btn btn--ghost"
				data-testid="cancel-invite-button"
				onclick={() => session.roomLeave()}
			>
				Cancel
			</button>
		</div>
		<p class="copy-status" data-testid="invite-copy-status" role="status">{copyStatus}</p>
	{:else if queued}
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
		<h1 class="display lobby-title" data-testid="phase-title">Draw. Guess. Swap.</h1>
		<p class="lede">
			One player draws a secret prompt while the other types guesses. Then you talk it over and swap
			pens for round two.
		</p>
		<p class="fineprint" data-testid="anonymous-note">
			Anonymous players only. No names, no accounts. Guess-only until the round ends.
		</p>
		<div class="lobby-actions">
			<button
				type="button"
				class="btn btn--primary"
				data-testid="queue-button"
				disabled={!online}
				onclick={() => session.queueJoin()}
			>
				{online ? 'Find a player' : 'Connecting…'}
			</button>
			<button
				type="button"
				class="btn btn--ghost"
				data-testid="invite-button"
				disabled={!online}
				onclick={() => session.roomCreate()}
			>
				Play with a friend
			</button>
		</div>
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

	.lobby-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px 10px;
		width: 100%;
	}

	.lobby-actions .btn {
		flex: 1 1 190px;
		min-width: 0;
		max-width: 240px;
	}

	.invite-link {
		width: 100%;
		padding: 10px 12px;
		border: 2px dashed var(--ink-mute);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		font-size: 0.82rem;
		overflow-wrap: anywhere;
	}

	.copy-status {
		min-height: 1.2em;
		font-size: 0.82rem;
		font-weight: 600;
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
