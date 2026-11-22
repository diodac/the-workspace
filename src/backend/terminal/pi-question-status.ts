type QuestionEvent = { active?: unknown; toolCallId?: unknown };
type PiExtension = { events: { on(name: string, listener: (event: QuestionEvent) => void): void } };

export default function installQuestionStatus(pi: PiExtension): void {
  if (!process.stdout.isTTY) return;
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
