import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app } from 'electron';
import type { PerformanceSample, PiProcess } from '../shared/runtime-status';

const execute = promisify(execFile);

async function samplePi(processes: PiProcess[]): Promise<Pick<PerformanceSample, 'pi' | 'piSessions'>> {
  const pending = new Set(processes.map(({ pid }) => pid));
  const rss = new Map<number, number>();
  let cpu = 0;
  let memory = 0;
  if (pending.size && process.platform !== 'win32') {
    try {
      const { stdout } = await execute('ps', ['-o', 'pid=,pcpu=,rss=', '-p', [...pending].join(',')], {
        timeout: 1500, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: 'C' },
      });
      for (const line of stdout.trim().split('\n')) {
        const match = /^(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)$/.exec(line.trim());
        if (!match || !pending.delete(Number(match[1]))) continue;
        const bytes = Number(match[3]) * 1024;
        rss.set(Number(match[1]), bytes);
        cpu += Number(match[2]);
        memory += bytes;
      }
    } catch { /* Attachment counts do not depend on OS metrics. */ }
  }
  return {
    pi: pending.size === 0 ? { cpu, memory, count: rss.size } : null,
    piSessions: processes.map((entry) => ({ ...entry, memory: rss.get(entry.pid) ?? null })),
  };
}

let lastSample: number | undefined;

export async function samplePerformance(processes: PiProcess[]): Promise<PerformanceSample> {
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
  return { electron, ...await samplePi(processes) };
}
