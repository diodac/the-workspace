import { createHash } from 'node:crypto';
import { session, type Session } from 'electron';

const configured = new WeakSet<Session>();

export function browserProfile(root: string): Session {
  // The canonical workspace path scopes browser data within this app's Electron profile.
  const key = createHash('sha256').update(root).digest('hex');
  const profile = session.fromPartition(`persist:workspace-browser-${key}`);
  if (!configured.has(profile)) {
    profile.setPermissionRequestHandler((_page, _permission, respond) => respond(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on('will-download', (event) => event.preventDefault());
    configured.add(profile);
  }
  return profile;
}
