import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleQuestionMark, CircleX, LoaderCircle, Moon } from 'lucide-react';

const indicators = {
  'agent-working': { Icon: LoaderCircle, label: 'Agent working', spinning: true },
  'agent-done': { Icon: CircleCheck, label: 'Turn complete' },
  'agent-question': { Icon: CircleQuestionMark, label: 'Question awaiting an answer' },
  'agent-blocked': { Icon: CircleQuestionMark, label: 'Agent needs input' },
  'agent-error': { Icon: CircleAlert, label: 'Agent error' },
  'agent-idle': { Icon: Circle, label: 'Agent idle' },
  'agent-unknown': { Icon: CircleDashed, label: 'Agent status unknown' },
  'agent-sleeping': { Icon: Moon, label: 'Pi session sleeping' },
  'agent-exited': { Icon: CircleX, label: 'Agent exited' },
  'browser-loading': { Icon: LoaderCircle, label: 'Page loading', spinning: true, size: 14 },
} satisfies Record<string, { Icon: typeof Circle; label: string; spinning?: boolean; size?: number }>;

export type ViewSignal = keyof typeof indicators;
const signalOrder = Object.keys(indicators) as ViewSignal[];

function orderedSignals(signals?: readonly ViewSignal[]) {
  return signals?.length ? signalOrder.filter((signal) => signals.includes(signal)) : [];
}

export function describeSignals(signals?: readonly ViewSignal[]): string | undefined {
  return orderedSignals(signals).map((signal) => indicators[signal].label).join(', ') || undefined;
}

export function SignalIndicators({ signals }: { signals?: readonly ViewSignal[] }) {
  if (!signals?.length) return null;
  return <span className="inline-flex shrink-0 items-center gap-1.5">
    {orderedSignals(signals).map((signal) => {
      const indicator = indicators[signal];
      const { Icon, label } = indicator;
      const spinning = 'spinning' in indicator && indicator.spinning;
      return <span key={signal} className="inline-flex items-center" title={label}>
        <Icon aria-hidden="true" size={'size' in indicator ? indicator.size : 12} data-signal={signal}
          className={`signal-icon shrink-0${spinning ? ' motion-safe:animate-spin' : ''}`} />
        <span className="sr-only">{label}</span>
      </span>;
    })}
  </span>;
}
