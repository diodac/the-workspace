import { installAppRestart, restartEndpointFile } from './pi-app-restart';

type QuestionEvent = { active?: unknown; toolCallId?: unknown };
type PiExtension = { events: { on(name: string, listener: (event: QuestionEvent) => void): void } };

export default function installQuestionStatus(pi: PiExtension & Parameters<typeof installAppRestart>[0]): void {
  if (!process.stdout.isTTY) return;
  // Use an existing -e entry so open Pi sessions can add this tool with /reload.
  installAppRestart(pi, new URL(`../${restartEndpointFile}`, import.meta.url));
  const questions = new Set<string>();
  pi.events.on('rpiv:ask-user:blocked', ({ active, toolCallId }) => {
    if (typeof toolCallId !== 'string' || typeof active !== 'boolean') return;
    const hadQuestions = questions.size > 0;
    if (active) questions.add(toolCallId);
    else questions.delete(toolCallId);
    if (hadQuestions === (questions.size > 0)) return;
    // A side record does not replace Pi's root work state.
    const record = questions.size ? 'state=blocked:kind=question:app=workspace' : 'state=clear';
    process.stdout.write(`\x1b]7501;${record}:id=workspace-questions\x1b\\`);
  });
}
