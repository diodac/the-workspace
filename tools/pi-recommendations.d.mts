export interface PiRecommendation {
  name: string;
  source: string;
  description: string;
  fork: boolean;
  status: 'configured' | 'alternative' | 'missing';
}
export function piRecommendations(agentDir?: string): Promise<PiRecommendation[]>;
