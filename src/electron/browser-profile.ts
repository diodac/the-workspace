import { createHash, randomUUID } from 'node:crypto';
import { session, type Session } from 'electron';
import { browserUrl } from '../shared/browser';

const configured = new WeakSet<Session>();

function restrictedProfile(profile: Session): Session {
  if (!configured.has(profile)) {
    profile.setPermissionRequestHandler((_page, _permission, respond) => respond(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on('will-download', (event) => event.preventDefault());
    configured.add(profile);
  }
  return profile;
}

export function browserProfile(root: string): Session {
  // The canonical workspace path scopes browser data within this app's Electron profile.
  const key = createHash('sha256').update(root).digest('hex');
  return restrictedProfile(session.fromPartition(`persist:workspace-browser-${key}`));
}

// Chromium children are created in the opener's BrowserContext, before
// createWindow runs. Both must start out in a partition never used by Pi.
const popupProfiles = new Map<string, Session>();
export const browserPopupProfiles = {
  acquire(root: string) {
    let profile = popupProfiles.get(root);
    if (!profile) {
      const key = createHash('sha256').update(root).digest('hex');
      profile = restrictedProfile(session.fromPartition(`workspace-browser-private-popup-${key}-${randomUUID()}`, { cache: false }));
      profile.setDevicePermissionHandler(() => false);
      profile.setDisplayMediaRequestHandler((_request, reply) => reply({}));
      profile.setSpellCheckerEnabled(false);
      // Also cover the initial network navigation and every redirect, even
      // if the renderer's new WebContents has not yet been attached to a view.
      profile.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
        reply({ cancel: (resourceType === 'mainFrame' || resourceType === 'subFrame') && !browserUrl(url) });
      });
      popupProfiles.set(root, profile);
    }
    return profile;
  },
  retire(root: string) {
    const profile = popupProfiles.get(root);
    // Never hand this context out again after clear, including if clearing fails.
    popupProfiles.delete(root);
    return async () => {
      if (!profile) return;
      await profile.clearData();
      await Promise.all([profile.clearAuthCache(), profile.closeAllConnections(), profile.cookies.flushStore()]);
    };
  },
};
