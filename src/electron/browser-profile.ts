import { createHash } from 'node:crypto';
import { session, type Session } from 'electron';
import { webUrl } from '../shared/web-url';

const configured = new WeakSet<Session>();

function restrictedProfile(profile: Session): Session {
  if (!configured.has(profile)) {
    profile.setPermissionRequestHandler((_page, _permission, respond) => respond(false));
    profile.setPermissionCheckHandler(() => false);
    profile.setDevicePermissionHandler(() => false);
    profile.setDisplayMediaRequestHandler((_request, reply) => reply({}));
    profile.on('will-download', (event, item, source) => {
      if (!source || source.isDestroyed() || source.session !== profile) { event.preventDefault(); return; }
      const url = item.getURL();
      const origin = webUrl(source.getURL())?.origin;
      const allowed = url.startsWith('data:') ? Boolean(origin)
        : url.startsWith('blob:') ? Boolean(origin && webUrl(url.slice(5))?.origin === origin)
        : Boolean(webUrl(url));
      if (!allowed) { event.preventDefault(); return; }
      // Electron's native save dialog chooses the path. Do not assign one here,
      // including when a site starts the download in response to a Pi action.
      item.setSaveDialogOptions({ title: 'Save Browser download', buttonLabel: 'Save' });
    });
    // Cover frame requests and redirects even before a native popup's
    // WebContents is handed back by Electron for adoption. Do not apply the
    // address-bar input limit to native requests, such as sign-in redirects.
    profile.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
      reply({ cancel: (resourceType === 'mainFrame' || resourceType === 'subFrame') && !webUrl(url) });
    });
    configured.add(profile);
  }
  return profile;
}

export function browserProfile(root: string): Session {
  // The canonical workspace path scopes browser data within this app's Electron profile.
  const key = createHash('sha256').update(root).digest('hex');
  return restrictedProfile(session.fromPartition(`persist:workspace-browser-${key}`));
}
