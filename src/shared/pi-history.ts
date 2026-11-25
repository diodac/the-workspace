export type HistoryImage = { mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string };
export type HistoryMessage = { kind: 'message'; id: string; role: 'user' | 'assistant' | 'custom'; timestamp: string; text: string; images: HistoryImage[] };
export type HistoryTool = { id: string; name: string; input?: string; output?: string; images?: HistoryImage[]; failed?: boolean };
export type HistoryItem = HistoryMessage
  | { kind: 'activity'; id: string; tools: HistoryTool[] }
  | { kind: 'compaction'; id: string; timestamp: string; summary: string };
export type PiHistory = { sessionId: string; items: HistoryItem[] };
export type PiHistoryRef = { attachment: string; sessionId: string };
