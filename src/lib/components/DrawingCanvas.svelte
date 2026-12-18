<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { DrawKind, StrokePoint, StrokeView } from '#lib/protocol.ts';
	import type { GameSession } from '#lib/client/session.svelte.ts';
	import { normalizePoint, type LiveStroke } from '#lib/client/strokes.svelte.ts';

	interface Props {
		session: GameSession;
		canDraw: boolean;
	}

	interface RenderStroke {
		id: string;
		kind: DrawKind;
		points: readonly StrokePoint[];
	}

	let { session, canDraw }: Props = $props();

	const LOGICAL_SIZE = 1000;
	const MAX_DPR = 2;
	const STROKE_STYLES: Record<DrawKind, { color: string; width: number }> = {
		scribble: { color: '#8a8072', width: 16 },
		finish: { color: '#1c1916', width: 12 }
	};

	let canvasEl: HTMLCanvasElement | undefined = $state();
	let cssSize = $state(0);

	let activePointerId: number | null = null;
	let geometryKey = '';
	let renderedBase: readonly StrokeView[] | null = null;
	let drawnCounts = new Map<string, number>();

	let effectiveCanDraw = $derived(canDraw && session.status === 'online');

	let ariaLabel = $derived.by(() => {
		const match = session.match;
		if (!match) return 'Drawing canvas';
		const phase = match.phase;
		if (phase === 'round1_scribble' || phase === 'round2_scribble') {
			return match.self.roundRole === 'A'
				? 'Drawing canvas. Draw your secret scribble.'
				: 'Drawing canvas. Locked and blank while your partner scribbles in secret.';
		}
		if (phase === 'round1_draw' || phase === 'round2_draw') {
			return match.self.canDraw
				? 'Drawing canvas. Your turn to finish the drawing.'
				: 'Drawing canvas. Locked. Watching your partner draw live.';
		}
		return 'Drawing canvas. Final drawing, not editable.';
	});

	function applyStyle(ctx: CanvasRenderingContext2D, kind: DrawKind): void {
		const style = STROKE_STYLES[kind];
		ctx.strokeStyle = style.color;
		ctx.fillStyle = style.color;
		ctx.lineWidth = style.width;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
	}

	function drawDot(ctx: CanvasRenderingContext2D, point: StrokePoint, radius: number): void {
		ctx.beginPath();
		ctx.arc(point.x * LOGICAL_SIZE, point.y * LOGICAL_SIZE, radius, 0, Math.PI * 2);
		ctx.fill();
	}

	function renderStrokeFull(ctx: CanvasRenderingContext2D, stroke: RenderStroke): void {
		const points = stroke.points;
		if (points.length === 0) return;
		applyStyle(ctx, stroke.kind);
		if (points.length === 1) {
			drawDot(ctx, points[0], STROKE_STYLES[stroke.kind].width / 2);
			return;
		}
		ctx.beginPath();
		ctx.moveTo(points[0].x * LOGICAL_SIZE, points[0].y * LOGICAL_SIZE);
		for (let i = 1; i < points.length; i += 1) {
			ctx.lineTo(points[i].x * LOGICAL_SIZE, points[i].y * LOGICAL_SIZE);
		}
		ctx.stroke();
	}

	function drawIncrement(ctx: CanvasRenderingContext2D, stroke: RenderStroke, drawn: number): void {
		const points = stroke.points;
		if (drawn === 0) {
			renderStrokeFull(ctx, stroke);
			return;
		}
		applyStyle(ctx, stroke.kind);
		for (let i = drawn; i < points.length; i += 1) {
			const from = points[i - 1];
			const to = points[i];
			if (from.x === to.x && from.y === to.y) continue;
			ctx.beginPath();
			ctx.moveTo(from.x * LOGICAL_SIZE, from.y * LOGICAL_SIZE);
			ctx.lineTo(to.x * LOGICAL_SIZE, to.y * LOGICAL_SIZE);
			ctx.stroke();
		}
	}

	function renderAll(base: readonly StrokeView[], live: readonly LiveStroke[], size: number): void {
		const el = canvasEl;
		if (!el || size <= 0) return;
		const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
		const backing = Math.max(1, Math.round(size * dpr));
		if (el.width !== backing || el.height !== backing) {
			el.width = backing;
			el.height = backing;
		}
		const ctx = el.getContext('2d');
		if (!ctx) return;
		const scale = backing / LOGICAL_SIZE;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		ctx.globalAlpha = 1;

		const key = String(backing);
		if (key !== geometryKey || base !== renderedBase) {
			geometryKey = key;
			renderedBase = base;
			ctx.clearRect(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);
			for (const stroke of base) renderStrokeFull(ctx, stroke);
			drawnCounts = new Map();
			for (const stroke of live) {
				renderStrokeFull(ctx, stroke);
				drawnCounts.set(stroke.id, stroke.points.length);
			}
			return;
		}

		for (const stroke of live) {
			const drawn = drawnCounts.get(stroke.id) ?? 0;
			if (drawn >= stroke.points.length) continue;
			drawIncrement(ctx, stroke, drawn);
			drawnCounts.set(stroke.id, stroke.points.length);
		}
	}

	$effect(() => {
		renderAll(session.strokes.base, session.strokes.live, cssSize);
	});

	function normalizeAt(event: PointerEvent, rect: DOMRect): { x: number; y: number } {
		if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
		return normalizePoint({
			x: (event.clientX - rect.left) / rect.width,
			y: (event.clientY - rect.top) / rect.height
		});
	}

	function releasePointer(pointerId: number): void {
		const el = canvasEl;
		if (!el || !el.hasPointerCapture(pointerId)) return;
		try {
			el.releasePointerCapture(pointerId);
		} catch {
			return;
		}
	}

	function stopPointer(): void {
		const pointerId = activePointerId;
		activePointerId = null;
		if (pointerId !== null) releasePointer(pointerId);
		session.strokes.endLocalStroke();
	}

	function handlePointerDown(event: PointerEvent): void {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (activePointerId !== null) return;
		if (!effectiveCanDraw) return;
		const el = canvasEl;
		if (!el) return;
		event.preventDefault();
		const rect = el.getBoundingClientRect();
		const strokeId = session.strokes.beginLocalStroke(normalizeAt(event, rect));
		if (strokeId === null) return;
		activePointerId = event.pointerId;
		try {
			el.setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best effort; moves over the canvas still draw
		}
	}

	function handlePointerMove(event: PointerEvent): void {
		if (event.pointerId !== activePointerId) return;
		if (!effectiveCanDraw) {
			stopPointer();
			return;
		}
		const el = canvasEl;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		if (typeof event.getCoalescedEvents === 'function') {
			const samples = event.getCoalescedEvents();
			if (samples.length > 0) {
				for (const sample of samples) {
					session.strokes.appendLocalPoint(normalizeAt(sample, rect));
				}
				return;
			}
		}
		session.strokes.appendLocalPoint(normalizeAt(event, rect));
	}

	function handlePointerUp(event: PointerEvent): void {
		if (event.pointerId !== activePointerId) return;
		stopPointer();
	}

	function handlePointerCancel(event: PointerEvent): void {
		if (event.pointerId !== activePointerId) return;
		stopPointer();
	}

	function handleLostPointerCapture(event: PointerEvent): void {
		if (event.pointerId !== activePointerId) return;
		stopPointer();
	}

	$effect(() => {
		if (!effectiveCanDraw && activePointerId !== null) stopPointer();
	});

	onDestroy(() => {
		stopPointer();
		geometryKey = '';
		renderedBase = null;
		drawnCounts = new Map();
	});
</script>

<div class={['canvas-frame', { live: effectiveCanDraw, locked: !effectiveCanDraw }]}>
	<canvas
		bind:this={canvasEl}
		bind:clientWidth={cssSize}
		class="canvas"
		data-testid="drawing-canvas"
		data-can-draw={effectiveCanDraw ? 'true' : 'false'}
		aria-label={ariaLabel}
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerCancel}
		onlostpointercapture={handleLostPointerCapture}
	></canvas>
</div>

<style>
	.canvas-frame {
		position: relative;
		width: min(100%, max(180px, calc(100dvh - 330px)), 540px);
		aspect-ratio: 1 / 1;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: var(--paper-bright);
		box-shadow:
			8px 10px 0 rgba(28, 25, 22, 0.14),
			var(--shadow-soft);
		overflow: hidden;
	}

	.canvas {
		display: block;
		width: 100%;
		height: 100%;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		cursor: default;
		background-color: #fbf7ef;
		background-image: radial-gradient(rgba(28, 25, 22, 0.09) 1px, transparent 1.3px);
		background-size: 18px 18px;
	}

	.canvas-frame.live .canvas {
		cursor: crosshair;
	}
</style>
