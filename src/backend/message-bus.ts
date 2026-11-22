type CommandShape = { request: unknown; response: unknown };
type Awaitable<T> = T | Promise<T>;

export class MessageBus<Commands extends Record<keyof Commands, CommandShape>, Events> {
  private readonly handlers: { [K in keyof Commands]?: (request: Commands[K]['request']) => Awaitable<Commands[K]['response']> } = Object.create(null);
  private readonly listeners: { [K in keyof Events]?: Set<(event: Events[K]) => Awaitable<void>> } = Object.create(null);

  register<K extends keyof Commands>(name: K, handler: NonNullable<(typeof this.handlers)[K]>): void {
    if (this.handlers[name]) throw new Error(`Command already registered: ${String(name)}`);
    this.handlers[name] = handler;
  }

  async execute<K extends keyof Commands>(name: K, request: Commands[K]['request']): Promise<Commands[K]['response']> {
    const handler = this.handlers[name];
    if (!handler) throw new Error(`Unknown command: ${String(name)}`);
    return await handler(request);
  }

  subscribe<K extends keyof Events>(name: K, listener: (event: Events[K]) => Awaitable<void>): () => void {
    const listeners = this.listeners[name] ??= new Set();
    const subscription = (event: Events[K]) => listener(event);
    listeners.add(subscription);
    return () => { listeners.delete(subscription); };
  }

  async publish<K extends keyof Events>(name: K, event: Events[K]): Promise<void> {
    const listeners = [...(this.listeners[name] ?? [])];
    const outcomes = await Promise.allSettled(listeners.map(async (listener) => listener(event)));
    const failures = outcomes.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, `Event delivery failed: ${String(name)}`);
  }
}
