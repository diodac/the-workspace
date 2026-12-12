import { canvasFileNameError, card, isCanvasFileName, isNodeId, maxCardSize, maxCoordinate,
  type CanvasDiagram, type CanvasFileName, type CanvasPosition, type CanvasSnapshot } from './canvas.mts';

export type CanvasCaptureRegion = CanvasPosition & { width: number; height: number };
export type CanvasCaptureInput = { root: string; taskId: string; file: CanvasFileName; snapshot: CanvasSnapshot; region?: CanvasCaptureRegion };
export type CanvasCaptureFrame = { rect: CanvasCaptureRegion; viewportWidth: number; viewportHeight: number };
type Request = { file: CanvasFileName; region?: CanvasCaptureRegion; nodeIds?: string[] };

const margin = 32;
const min = -maxCoordinate - margin;
const max = maxCoordinate + maxCardSize + margin;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const int = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

export function readCanvasScreenshotRequest(input: unknown): Request {
  // Older Workspace Pi sessions sent only the file name.
  const fields = typeof input === 'string' ? { file: input } : input;
  if (!record(fields) || Object.keys(fields).some(key => !['file', 'region', 'nodeIds'].includes(key))) {
    throw new Error('Invalid Canvas screenshot request.');
  }
  const { file, region, nodeIds } = fields;
  if (!isCanvasFileName(file)) throw new Error(canvasFileNameError);
  if (region !== undefined && nodeIds !== undefined) throw new Error('Use either region or nodeIds for a Canvas screenshot, not both.');
  if (region !== undefined) {
    const { x, y, width, height } = record(region) && Object.keys(region).length === 4 ? region : {};
    if (!int(x) || !int(y) || !int(width) || !int(height) || width < 1 || height < 1
      || x < min || y < min || x + width > max || y + height > max) {
      throw new Error('Canvas screenshot region must have integer x, y, width and height within the canvas bounds, with positive dimensions.');
    }
    return { file, region: { x, y, width, height } };
  }
  if (nodeIds !== undefined) {
    if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > 128 || !nodeIds.every(isNodeId) || new Set(nodeIds).size !== nodeIds.length) {
      throw new Error('Provide between 1 and 128 distinct Canvas node IDs.');
    }
    return { file, nodeIds };
  }
  return { file };
}

export function canvasScreenshotRegion(diagram: CanvasDiagram, { region, nodeIds }: Request): CanvasCaptureRegion | undefined {
  if (region) return region;
  if (!nodeIds?.length) return;
  const selected = new Set(nodeIds);
  const cards = diagram.nodes.filter(({ id }) => selected.has(id));
  if (cards.length !== nodeIds.length) throw new Error('At least one requested card does not exist in this Canvas.');
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { id, size = card } of cards) {
    const { x, y } = diagram.layout[id];
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + size.width); bottom = Math.max(bottom, y + size.height);
  }
  return { x: left - margin, y: top - margin, width: right - left + 2 * margin, height: bottom - top + 2 * margin };
}
