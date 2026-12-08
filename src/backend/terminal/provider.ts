import type { AgentActivity, TerminalColors, TerminalOutput, TerminalSize } from '../../shared/desktop-api';

export type TerminalLabels = Record<string, string>;
export type LiveTerminal = {
  address: string;
  cwd: string;
  name?: string;
  parent?: string;
  labels: Record<string, unknown>;
  activity: AgentActivity;
};
export type TerminalLaunch = {
  argv: string[];
  cwd: string;
  size: TerminalSize;
  colors: TerminalColors;
  name: string;
  env: Record<string, string>;
  labels: TerminalLabels;
};
export interface SessionStream {
  next(): Promise<TerminalOutput>;
  write(text: string): void;
  resize(size: TerminalSize): void;
  updateColors(colors: TerminalColors): void;
  close(): void;
}
export interface TerminalControl {
  coreId: string;
  list(labels?: TerminalLabels): Promise<LiveTerminal[]>;
  launch(request: TerminalLaunch): Promise<string>;
  setLabels(address: string, labels: TerminalLabels): Promise<void>;
  attach(address: string, size: TerminalSize, colors: TerminalColors, observe?: boolean): Promise<SessionStream>;
  end(address: string): Promise<void>;
  close(): void;
}
export interface TerminalProvider {
  connect(): Promise<TerminalControl>;
  watchAgent(coreId: string, address: string, publish: (activity: AgentActivity, live: boolean, available?: boolean) => void, setPid: (pid: number | undefined) => void, coreMismatch?: () => void): () => void;
  watchList(labels: TerminalLabels, changed: () => void): () => void;
}
