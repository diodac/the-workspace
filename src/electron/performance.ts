import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app } from 'electron';
import type { PerformanceSample, ProcessUsage } from '../shared/runtime-status';

const execute = promisify(execFile);

async function samplePi(pids: number[]): Promise<ProcessUsage | null> {
  if (pids.length === 0) return { cpu: 0, memory: 0, count: 0 };
  if (process.platform === 'win32') return null;
  try {
    const { stdout } = await execute('ps', ['-o', 'pid=,pcpu=,rss=', '-p', pids.join(',')], {
      timeout: 1500, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: 'C' },
    });
    const pending = new Set(pids);
    let cpu = 0;
    let memory = 0;
    for (const line of stdout.trim().split('\n')) {
      const match = /^(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)$/.exec(line.trim());
      if (!match || !pending.delete(Number(match[1]))) continue;
      cpu += Number(match[2]);
      memory += Number(match[3]) * 1024;
    }
    return pending.size === 0 ? { cpu, memory, count: pids.length } : null;
  } catch { return null; }
}

let lastSample: number | undefined;

export async function samplePerformance(pids: number[]): Promise<PerformanceSample> {
  const now = performance.now();
  const primed = lastSample !== undefined && now - lastSample < 8_000;
  const group = () => ({ cpu: primed ? 0 : null, memory: 0, count: 0 });
  const electron: PerformanceSample['electron'] = { main: group(), renderer: group(), other: group() };
  for (const metric of app.getAppMetrics()) {
    const usage = electron[metric.type === 'Browser' ? 'main' : metric.type === 'Tab' ? 'renderer' : 'other'];
    if (usage.cpu !== null) usage.cpu += metric.cpu.percentCPUUsage;
    usage.memory += metric.memory.workingSetSize * 1024;
    usage.count++;
  }
  lastSample = now;
  return { electron, pi: await samplePi(pids) };
}
