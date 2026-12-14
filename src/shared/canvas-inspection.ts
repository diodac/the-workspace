import type { CanvasFileName } from './canvas.mts';

export type CanvasLayoutProblem =
  | { kind: 'overlapping-cards'; nodeIds: [string, string] }
  | { kind: 'clipped-title' | 'clipped-labels'; nodeId: string }
  | { kind: 'caption-overlaps-card'; edgeId: string; nodeId: string };
export type CanvasLayoutReport = { problems: CanvasLayoutProblem[]; truncated: boolean };
export type CanvasOpenRequest = { root: string; taskId: string; file: CanvasFileName; fit: boolean };
