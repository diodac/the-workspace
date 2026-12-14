import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const defaults = { systemNotification: true, sound: true };
export type TurnCompletionPreference = keyof typeof defaults;
type Preferences = Readonly<typeof defaults>;

function read(file: string): Preferences {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<Preferences> | null;
    return {
      systemNotification: typeof saved?.systemNotification === 'boolean' ? saved.systemNotification : defaults.systemNotification,
      sound: typeof saved?.sound === 'boolean' ? saved.sound : defaults.sound,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Could not read turn completion preferences:', error);
    return defaults;
  }
}

export function createTurnCompletionPreferences(file: string) {
  let preferences = read(file);
  return {
    get: () => preferences,
    set(key: TurnCompletionPreference, enabled: boolean) {
      if (preferences[key] === enabled) return;
      const next = { ...preferences, [key]: enabled };
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
        renameSync(temporary, file);
        preferences = next;
      } finally { rmSync(temporary, { force: true }); }
    },
  };
}
