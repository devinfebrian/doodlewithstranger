import type { DrawKind, StrokePoint } from './protocol';

export const LOGICAL_CANVAS_SIZE = 1000;

export const STROKE_STYLES: Record<DrawKind, { color: string; width: number }> = {
	scribble: { color: '#8a8072', width: 16 },
	finish: { color: '#1c1916', width: 12 }
};

export interface RenderableStroke {
	kind: DrawKind;
	points: readonly StrokePoint[];
}

export function applyStrokeStyle(ctx: CanvasRenderingContext2D, kind: DrawKind): void {
	const style = STROKE_STYLES[kind];
	ctx.strokeStyle = style.color;
	ctx.fillStyle = style.color;
	ctx.lineWidth = style.width;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
}

function drawDot(ctx: CanvasRenderingContext2D, point: StrokePoint, radius: number): void {
	ctx.beginPath();
	ctx.arc(point.x * LOGICAL_CANVAS_SIZE, point.y * LOGICAL_CANVAS_SIZE, radius, 0, Math.PI * 2);
	ctx.fill();
}

export function renderStrokeFull(ctx: CanvasRenderingContext2D, stroke: RenderableStroke): void {
	const points = stroke.points;
	if (points.length === 0) return;
	applyStrokeStyle(ctx, stroke.kind);
	if (points.length === 1) {
		drawDot(ctx, points[0], STROKE_STYLES[stroke.kind].width / 2);
		return;
	}
	ctx.beginPath();
	ctx.moveTo(points[0].x * LOGICAL_CANVAS_SIZE, points[0].y * LOGICAL_CANVAS_SIZE);
	for (let index = 1; index < points.length; index += 1) {
		ctx.lineTo(points[index].x * LOGICAL_CANVAS_SIZE, points[index].y * LOGICAL_CANVAS_SIZE);
	}
	ctx.stroke();
}
