<script lang="ts">
	import { untrack } from 'svelte';
	import {
		MAX_CHAT_LENGTH,
		MAX_GUESS_LENGTH,
		type MatchView
	} from '#lib/protocol.ts';
	import type { GameSession } from '#lib/client/session.svelte.ts';
	import Countdown from './Countdown.svelte';
	import DrawingCanvas from './DrawingCanvas.svelte';

	interface Props {
		session: GameSession;
		match: MatchView;
	}

	type Tab = 'canvas' | 'guesses' | 'chat';

	let { session, match }: Props = $props();

	let phase = $derived(match.phase);
	let round = $derived(match.round);
	let isMatched = $derived(phase === 'matched');
	let isDraw = $derived(phase === 'round1_draw' || phase === 'round2_draw');
	let isReveal = $derived(phase === 'round1_reveal');
	let isComplete = $derived(phase === 'complete');
	let isAbandoned = $derived(phase === 'abandoned');
	let isDrawer = $derived(match.self.roundRole === 'A');
	let roleLabel = $derived(isDrawer ? 'Drawer' : 'Guesser');
	let online = $derived(session.status === 'online');
	let hasTimer = $derived(session.remainingSeconds !== null && (isMatched || isDraw));
	let result = $derived(match.roundResult);
	let completedRounds = $derived(
		[...match.completedRounds].sort((first, second) => first.round - second.round)
	);
	let prompt = $derived(match.self.prompt);
	let abandonedMessage = $derived(
		match.abandonedReason === 'persistence'
			? 'This match ended because it could not be saved. You can start a new one.'
			: 'A player lost connection.'
	);

	let activeTab = $state<Tab>('canvas');
	let unreadChat = $state(0);
	let lastChatCount = 0;
	let lastPhaseKey = '';
	let guessDraft = $state('');
	let chatDraft = $state('');

	$effect(() => {
		const key = `${match.id}:${match.round}:${match.phase}`;
		if (key === lastPhaseKey) return;
		lastPhaseKey = key;
		activeTab = 'canvas';
		unreadChat = 0;
		lastChatCount = untrack(() => match.chat.length);
	});

	$effect(() => {
		const count = match.chat.length;
		if (count > lastChatCount) {
			if (activeTab !== 'chat') unreadChat += count - lastChatCount;
			lastChatCount = count;
		}
	});

	let phaseLabel = $derived.by(() => {
		if (isMatched) return 'Ready';
		if (isDraw) return 'Draw';
		if (isReveal) return 'Reveal';
		if (isComplete) return 'Complete';
		return 'Ended';
	});

	let phaseTitle = $derived.by(() => {
		if (isDraw) return isDrawer ? 'Draw the prompt' : 'Guess the drawing';
		if (isReveal) return 'Round 1';
		if (isComplete) return 'That is a wrap';
		if (isAbandoned) return 'Match ended';
		return 'Get ready';
	});

	let phaseHint = $derived.by(() => {
		if (isMatched) {
			return isDrawer
				? 'You draw first. The clock starts in a moment.'
				: 'Your partner draws first. Watch and guess.';
		}
		if (isDraw) {
			return isDrawer
				? 'Draw the prompt. Your partner sees every stroke live.'
				: 'Type guesses below. The drawer sees them live.';
		}
		if (isReveal) return 'Talk it over, then both press next to swap roles.';
		if (isComplete) return 'Both rounds are done. Chat or go again.';
		return '';
	});

	let revealNote = $derived(
		round === 1
			? 'Roles swap next. Both players press next to continue.'
			: 'That is the wrap-up. Rematch or find a new player.'
	);

	function roleInRound(roundNumber: number): string {
		if (roundNumber === round) return roleLabel;
		return isDrawer ? 'Guesser' : 'Drawer';
	}

	function selectTab(tab: Tab): void {
		activeTab = tab;
		if (tab === 'chat') {
			unreadChat = 0;
			lastChatCount = match.chat.length;
		}
	}

	function submitGuess(event: SubmitEvent): void {
		event.preventDefault();
		if (!online) return;
		const text = guessDraft;
		guessDraft = '';
		session.guessSubmit(text);
	}

	function submitChat(event: SubmitEvent): void {
		event.preventDefault();
		if (!online) return;
		const text = chatDraft;
		chatDraft = '';
		session.chatSend(text);
	}

	function secondsText(timeMs: number): string {
		return `${(timeMs / 1000).toFixed(1)}s`;
	}
</script>

<section class="stage">
	<div class="hud">
		<div class="players">
			<div class="player">
				<span class="player-label">You</span>
				<span class="alias" data-testid="alias-you">{match.self.alias}</span>
			</div>
			<span class="versus" aria-hidden="true">vs</span>
			<div class="player">
				<span class="player-label">Partner</span>
				<span class="alias" data-testid="alias-opponent">{match.opponent.alias}</span>
				<span
					class={['presence', { 'is-offline': !match.opponent.online }]}
					data-testid="opponent-status"
					data-online={match.opponent.online}
				>
					<span class="presence-dot" aria-hidden="true"></span>
					{match.opponent.online ? 'Online' : 'Offline'}
				</span>
			</div>
		</div>
		<div class="badges">
			<span class="role-badge" data-testid="role-badge">{roleLabel}</span>
			{#if match.category}
				<span class="category-chip"><span data-testid="category">{match.category}</span></span>
			{/if}
		</div>
	</div>

	<div class="stage-head">
		<p class="eyebrow">
			{isDraw || isReveal ? `Round ${round} · ${phaseLabel}` : phaseLabel}
		</p>
		<h1 class="display phase-title" data-testid="phase-title">{phaseTitle}</h1>
		{#if phaseHint}
			<p class="phase-hint">{phaseHint}</p>
		{/if}
		{#if isReveal || isComplete}
			<p class="reveal-note" data-testid="reveal-note">{revealNote}</p>
		{/if}
	</div>

	{#if isDrawer && prompt && (isMatched || isDraw)}
		<div class="prompt-card" data-testid="prompt-card">
			<span class="prompt-label">Draw this</span>
			<p class="prompt-word" data-testid="prompt">{prompt}</p>
		</div>
	{/if}

	{#if isDraw}
		<div class="canvas-area">
			<DrawingCanvas {session} canDraw={match.self.canDraw} />
		</div>
	{/if}

	{#if isDraw && !isDrawer}
		<form class="guess-form" aria-label="Submit a guess" onsubmit={submitGuess} novalidate>
			<label class="field-label" for="guess-input">Your guess</label>
			<div class="field-row">
				<input
					id="guess-input"
					class="field-input"
					data-testid="guess-input"
					type="text"
					maxlength={MAX_GUESS_LENGTH}
					autocomplete="off"
					enterkeyhint="send"
					disabled={!online}
					value={guessDraft}
					oninput={(event) => {
						guessDraft = event.currentTarget.value;
					}}
				/>
				<button class="btn btn--primary" type="submit" data-testid="guess-submit" disabled={!online}>
					Guess
				</button>
			</div>
			{#if match.guesses.length > 0}
				<ul class="guess-feed" data-testid="guess-feed">
					{#each match.guesses as guess, index (index)}
						<li class:correct={guess.correct}>{guess.text}</li>
					{/each}
				</ul>
			{/if}
		</form>
	{/if}

	{#if isDraw && isDrawer && match.guesses.length > 0}
		<ul class="guess-feed drawer-feed" data-testid="guess-feed">
			{#each match.guesses as guess, index (index)}
				<li class:correct={guess.correct}>{guess.text}</li>
			{/each}
		</ul>
	{/if}

	{#if (isReveal || isComplete) && result}
		<article
			class="result-card"
			data-testid="round-result"
			data-guessed={result.guessed}
			aria-label={`Round ${result.round} result`}
		>
			<div class="result-head">
				<h2 class="card-title">Round {result.round} result</h2>
				<span class={['outcome-pill', { guessed: result.guessed }]} data-testid="reveal-outcome">
					{result.guessed ? 'Guessed!' : 'Not guessed'}
				</span>
			</div>
			<dl class="result-grid">
				<div class="result-row">
					<dt>Category</dt>
					<dd data-testid="reveal-category">{result.category}</dd>
				</div>
				<div class="result-row">
					<dt>Prompt</dt>
					<dd data-testid="reveal-prompt">{result.prompt}</dd>
				</div>
				<div class="result-row">
					<dt>Time</dt>
					<dd data-testid="reveal-time">{secondsText(result.timeMs)}</dd>
				</div>
				<div class="result-row">
					<dt>Guesses</dt>
					<dd data-testid="reveal-attempts">{result.attempts}</dd>
				</div>
			</dl>
			<p class="result-role" data-testid="reveal-role">You were {roleLabel}</p>
		</article>
	{/if}

	{#if isComplete}
		<section class="summaries" aria-label="Round summaries">
			{#each completedRounds as item (item.round)}
				<article
					class="result-card summary-card"
					data-testid={`round-summary-${item.round}`}
					data-guessed={item.guessed}
				>
					<div class="result-head">
						<h2 class="card-title">Round {item.round}</h2>
						<span class={['outcome-pill', { guessed: item.guessed }]}>
							{item.guessed ? 'Guessed' : 'Not guessed'}
						</span>
					</div>
					<dl class="result-grid">
						<div class="result-row">
							<dt>Prompt</dt>
							<dd>{item.prompt}</dd>
						</div>
						<div class="result-row">
							<dt>Guesses</dt>
							<dd>{item.attempts}</dd>
						</div>
					</dl>
					<p class="result-role">You were {roleInRound(item.round)}</p>
				</article>
			{/each}
		</section>
	{/if}

	{#if isReveal || isComplete}
		<div class="tabs" role="tablist" aria-label="Round details">
			<button
				type="button"
				role="tab"
				class={['tab', { active: activeTab === 'canvas' }]}
				aria-selected={activeTab === 'canvas'}
				data-testid="tab-canvas"
				onclick={() => selectTab('canvas')}
			>
				Canvas
			</button>
			<button
				type="button"
				role="tab"
				class={['tab', { active: activeTab === 'guesses' }]}
				aria-selected={activeTab === 'guesses'}
				data-testid="tab-guesses"
				onclick={() => selectTab('guesses')}
			>
				Guesses
				{#if match.guesses.length > 0}
					<span class="tab-badge" data-testid="guesses-badge">{match.guesses.length}</span>
				{/if}
			</button>
			<button
				type="button"
				role="tab"
				class={['tab', { active: activeTab === 'chat' }]}
				aria-selected={activeTab === 'chat'}
				data-testid="tab-chat"
				onclick={() => selectTab('chat')}
			>
				Chat
				{#if unreadChat > 0}
					<span class="tab-badge" data-testid="chat-unread-badge">{unreadChat}</span>
				{/if}
			</button>
		</div>

		<div class="tab-panel">
			{#if activeTab === 'canvas'}
				<div class="canvas-area">
					<DrawingCanvas {session} canDraw={false} />
				</div>
			{:else if activeTab === 'guesses'}
				<ol class="guess-list" data-testid="guess-list">
					{#each match.guesses as guess, index (index)}
						<li class={['guess-item', { correct: guess.correct }]} data-testid="guess-item">
							<span class="guess-index">#{index + 1}</span>
							<span class="guess-text">{guess.text}</span>
							{#if guess.correct}
								<span class="guess-mark">Correct</span>
							{/if}
						</li>
					{:else}
						<li class="empty">No guesses in this round.</li>
					{/each}
				</ol>
			{:else}
				<div class="chat-panel">
					<div class="chat-messages" data-testid="chat-messages">
						{#each match.chat as message, index (index)}
							<div
								class={['chat-message', { self: message.self }]}
								data-testid="chat-message"
							>
								<span class="chat-alias">{message.self ? 'You' : message.alias}</span>
								<p class="chat-text">{message.text}</p>
							</div>
						{:else}
							<p class="empty">No messages yet. Say something about the round.</p>
						{/each}
					</div>
					<form class="chat-form" aria-label="Send a message" onsubmit={submitChat} novalidate>
						<input
							class="field-input"
							data-testid="chat-input"
							type="text"
							maxlength={MAX_CHAT_LENGTH}
							autocomplete="off"
							enterkeyhint="send"
							placeholder="Message…"
							disabled={!online}
							value={chatDraft}
							oninput={(event) => {
								chatDraft = event.currentTarget.value;
							}}
						/>
						<button class="btn btn--primary" type="submit" data-testid="chat-submit" disabled={!online}>
							Send
						</button>
					</form>
				</div>
			{/if}
		</div>
	{/if}

	{#if isAbandoned}
		<p class="abandoned" data-testid="abandoned-message">{abandonedMessage}</p>
	{/if}

	{#if hasTimer}
		<div class="timer-row">
			<Countdown {session} />
		</div>
	{/if}

	{#if isReveal}
		<div class="actions">
			{#if !match.opponent.online}
				<p class="notice" data-testid="opponent-disconnected">Opponent reconnecting…</p>
				<button
					type="button"
					class="btn btn--primary"
					data-testid="find-new-player-button"
					disabled={!online}
					onclick={() => session.queueJoin()}
				>
					Find a new player
				</button>
			{:else}
				<button
					type="button"
					class="btn btn--primary"
					data-testid="next-round-button"
					disabled={!online || match.self.ready}
					onclick={() => session.nextReady()}
				>
					<span>{match.self.ready ? 'You are ready' : 'Next round'}</span>
					{#if match.opponent.ready}
						<span class="ready-pill" data-testid="opponent-ready-indicator">Opponent ready</span>
					{/if}
				</button>
			{/if}
			{#if !online}
				<p class="fineprint">Reconnect to continue.</p>
			{/if}
		</div>
	{/if}

	{#if isComplete}
		<div class="actions">
			{#if !match.opponent.online}
				<p class="notice" data-testid="opponent-disconnected">
					Opponent left. Find a new player.
				</p>
			{/if}
			{#if match.self.ready}
				<p class="ready-note">You are ready for a rematch</p>
			{/if}
			<div class="action-row">
				<button
					type="button"
					class="btn btn--primary"
					data-testid="rematch-button"
					disabled={!online || !match.opponent.online || match.self.ready}
					onclick={() => session.rematchReady()}
				>
					<span>{match.self.ready ? 'You are ready' : 'Rematch'}</span>
					{#if match.opponent.ready}
						<span class="ready-pill" data-testid="opponent-ready-indicator">Opponent ready</span>
					{/if}
				</button>
				<button
					type="button"
					class="btn btn--ghost"
					data-testid="find-new-player-button"
					disabled={!online}
					onclick={() => session.queueJoin()}
				>
					Find a new player
				</button>
			</div>
			{#if !online}
				<p class="fineprint">Reconnect to play again.</p>
			{/if}
		</div>
	{/if}

	{#if isAbandoned}
		<div class="actions">
			<button
				type="button"
				class="btn btn--primary"
				data-testid="find-new-player-button"
				disabled={!online}
				onclick={() => session.queueJoin()}
			>
				Find a new player
			</button>
		</div>
	{/if}
</section>

<style>
	.stage {
		width: 100%;
		max-width: 640px;
		margin: 0 auto;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-height: 0;
	}

	.hud {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		padding: 2px 2px 0;
	}

	.players {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		min-width: 0;
	}

	.player {
		display: inline-flex;
		align-items: baseline;
		gap: 5px;
		min-width: 0;
	}

	.player-label {
		font-size: 0.62rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.alias {
		font-family: var(--font-display);
		font-size: 1.05rem;
		font-weight: 700;
		font-style: italic;
		overflow-wrap: anywhere;
	}

	.versus {
		font-size: 0.66rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.presence {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 0.68rem;
		font-weight: 600;
		color: var(--ok);
		white-space: nowrap;
	}

	.presence.is-offline {
		color: var(--danger);
	}

	.presence-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: currentColor;
	}

	.badges {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.role-badge {
		display: inline-flex;
		align-items: center;
		padding: 4px 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--ink);
		color: var(--paper-bright);
		font-size: 0.68rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}

	.category-chip {
		display: inline-flex;
		align-items: center;
		padding: 4px 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper-bright);
		font-size: 0.78rem;
		font-weight: 700;
		letter-spacing: 0.02em;
	}

	.stage-head {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		text-align: center;
	}

	.phase-title {
		font-size: clamp(1.85rem, 7vw, 2.7rem);
		overflow-wrap: anywhere;
	}

	.phase-hint {
		max-width: 38ch;
		font-size: 0.9rem;
		color: var(--ink-soft);
	}

	.reveal-note {
		font-size: 0.84rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.prompt-card {
		align-self: center;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 8px 18px;
		border: 3px solid var(--ink);
		border-radius: var(--radius-lg);
		background: var(--accent);
		box-shadow: var(--shadow-ink);
	}

	.prompt-label {
		font-size: 0.62rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
	}

	.prompt-word {
		font-family: var(--font-display);
		font-size: clamp(1.6rem, 7vw, 2.2rem);
		font-weight: 900;
		font-style: italic;
		line-height: 1.05;
	}

	.canvas-area {
		display: flex;
		justify-content: center;
		width: 100%;
	}

	.timer-row {
		width: 100%;
		max-width: 420px;
		margin: 0 auto;
	}

	.guess-form,
	.chat-panel,
	.tab-panel {
		width: 100%;
		min-width: 0;
	}

	.guess-form {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-width: 460px;
		margin: 0 auto;
		padding: 12px 14px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		box-shadow: 4px 5px 0 rgba(28, 25, 22, 0.14);
	}

	.field-label {
		font-family: var(--font-display);
		font-size: 1.05rem;
		font-weight: 800;
	}

	.field-row {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.field-input {
		width: 100%;
		min-width: 0;
		min-height: 46px;
		padding: 9px 12px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: #fffdf8;
		color: var(--ink);
		font-family: var(--font-body);
		font-size: 1rem;
		line-height: 1.3;
	}

	.field-input:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}

	.guess-feed {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.guess-feed.drawer-feed {
		justify-content: center;
		max-width: 460px;
		margin: 0 auto;
	}

	.guess-feed li {
		padding: 3px 9px;
		border: 1.5px solid var(--ink-mute);
		border-radius: 999px;
		font-size: 0.78rem;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.guess-feed li.correct {
		border-color: var(--ok);
		background: #e8f5e9;
		color: var(--ink);
	}

	.result-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
		padding: 12px 14px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		box-shadow: 4px 5px 0 rgba(28, 25, 22, 0.14);
		min-width: 0;
	}

	.result-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.card-title {
		font-family: var(--font-display);
		font-size: 1.15rem;
		font-weight: 800;
		color: var(--ink);
	}

	.outcome-pill {
		padding: 3px 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		font-size: 0.72rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		background: var(--paper);
	}

	.outcome-pill.guessed {
		background: var(--ok);
		color: var(--paper-bright);
	}

	.result-grid {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
	}

	.result-row {
		display: grid;
		grid-template-columns: minmax(62px, auto) minmax(0, 1fr);
		gap: 8px;
		align-items: baseline;
	}

	.result-row dt {
		font-size: 0.64rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.result-row dd {
		margin: 0;
		font-size: 0.9rem;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.result-role {
		font-size: 0.8rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.summaries {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
	}

	.tabs {
		display: flex;
		gap: 6px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
		padding: 4px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper-bright);
	}

	.tab {
		flex: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		min-height: 38px;
		padding: 4px 8px;
		border: 2px solid transparent;
		border-radius: 999px;
		background: transparent;
		font-family: var(--font-body);
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--ink-soft);
		cursor: pointer;
	}

	.tab.active {
		border-color: var(--ink);
		background: var(--ink);
		color: var(--paper-bright);
	}

	.tab-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		border-radius: 999px;
		background: var(--accent);
		color: var(--ink);
		font-size: 0.68rem;
		font-weight: 800;
	}

	.tab-panel {
		max-width: 460px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.guess-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		padding: 10px 12px;
		list-style: none;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
	}

	.guess-item {
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding: 4px 0;
		border-bottom: 1px solid var(--line);
		font-size: 0.9rem;
	}

	.guess-item:last-child {
		border-bottom: none;
	}

	.guess-item.correct .guess-text {
		font-weight: 800;
	}

	.guess-index {
		font-size: 0.7rem;
		font-weight: 700;
		color: var(--ink-mute);
	}

	.guess-text {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.guess-mark {
		font-size: 0.66rem;
		font-weight: 800;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--ok);
	}

	.chat-panel {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.chat-messages {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 240px;
		overflow-y: auto;
		padding: 10px 12px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
	}

	.chat-message {
		display: flex;
		flex-direction: column;
		gap: 1px;
		align-items: flex-start;
		max-width: 85%;
	}

	.chat-message.self {
		align-self: flex-end;
		align-items: flex-end;
		text-align: right;
	}

	.chat-alias {
		font-size: 0.64rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--ink-mute);
	}

	.chat-text {
		padding: 6px 10px;
		border: 1.5px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}

	.chat-message.self .chat-text {
		background: var(--accent);
	}

	.chat-form {
		display: flex;
		gap: 8px;
	}

	.chat-form .field-input {
		flex: 1;
	}

	.chat-form .btn {
		flex: none;
	}

	.empty {
		font-size: 0.86rem;
		color: var(--ink-mute);
		text-align: center;
		padding: 8px 0;
	}

	.abandoned {
		text-align: center;
		font-size: 1rem;
		font-weight: 600;
		color: var(--ink-soft);
		max-width: 36ch;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
	}

	.action-row {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px 10px;
		width: 100%;
	}

	.action-row .btn {
		flex: 1 1 180px;
		max-width: 220px;
	}

	.notice {
		font-size: 0.86rem;
		font-weight: 700;
		color: var(--danger);
		text-align: center;
	}

	.ready-note {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.ready-pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 7px;
		border-radius: 999px;
		background: var(--ink);
		color: var(--paper-bright);
		font-size: 0.64rem;
		font-weight: 800;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.actions .btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
	}

	.actions .fineprint {
		text-align: center;
	}

	@media (min-width: 520px) {
		.field-row {
			flex-direction: row;
		}

		.field-row .field-input {
			flex: 1;
		}

		.field-row .btn {
			flex: none;
			white-space: nowrap;
		}
	}
</style>
