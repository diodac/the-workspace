import { randomBytes } from 'node:crypto';
import { installAppRestart, restartEndpointFile } from './pi-app-restart';

type QuestionEvent = { active?: unknown; toolCallId?: unknown };
type PiExtension = { events: { on(name: string, listener: (event: QuestionEvent) => void): void } };

export default function installQuestionStatus(pi: PiExtension & Parameters<typeof installAppRestart>[0]): void {
  if (!process.stdout.isTTY) return;
  // Use an existing -e entry so open Pi sessions can add this tool with /reload.
  installAppRestart(pi, new URL(`../${restartEndpointFile}`, import.meta.url));
  const questions = new Set<string>();
  let recordId: string | undefined;
  pi.events.on('rpiv:ask-user:blocked', ({ active, toolCallId }) => {
    if (typeof toolCallId !== 'string' || typeof active !== 'boolean') return;
    if (active) questions.add(toolCallId);
    else questions.delete(toolCallId);
    // Keep the same record for an uninterrupted batch, but never reuse it for a new question.
    if (questions.size && !recordId) {
      // Herdr limits OSC record IDs to 32 characters.
      recordId = `wq-${randomBytes(12).toString('hex')}`;
      process.stdout.write(`\x1b]7501;state=blocked:kind=question:app=workspace:id=${recordId}\x1b\\`);
    } else if (!questions.size && recordId) {
      process.stdout.write(`\x1b]7501;state=clear:id=${recordId}\x1b\\`);
      recordId = undefined;
    }
  });
}
