import type { BrowserState } from '../../shared/browser';

type Submission = { url: string };
type AddressBar = { committed: string; entry?: { kind: 'pending' | 'pending-edited' | 'retry'; submission: Submission } };
type AddressEvent = { kind: 'commit'; url: string }
  | { kind: 'submit' | 'settle' | 'fail'; submission: Submission }
  | { kind: 'edit' | 'replace' | 'reset' };
type Replacement = 'back' | 'forward' | 'reload';
type NavigationCommand = { action: 'navigate'; url: string } | { action: 'cancel' | Replacement };

export function initialBrowserAddress(url?: string): AddressBar {
  return { committed: url ?? '' };
}

export function browserAddressBar(state: AddressBar, event: AddressEvent): AddressBar {
  switch (event.kind) {
    // Pi-compatible cards retain their saved address after clearing Browser data.
    case 'commit': return { committed: event.url || state.committed };
    case 'reset': return initialBrowserAddress();
    case 'submit': return { committed: state.committed, entry: { kind: 'pending', submission: event.submission } };
    case 'edit':
      if (state.entry?.kind === 'pending') return { ...state, entry: { ...state.entry, kind: 'pending-edited' } };
      if (state.entry?.kind === 'retry') return { committed: state.committed };
      return state;
    case 'replace': return state.entry ? { committed: state.committed } : state;
    case 'fail':
    case 'settle':
      if (state.entry?.submission !== event.submission) return state;
      if (event.kind === 'fail' && state.entry.kind === 'pending') {
        return { ...state, entry: { kind: 'retry', submission: event.submission } };
      }
      return { committed: state.committed };
  }
}

export function browserAddressControls(bar: AddressBar, draft: string | undefined, page?: Pick<BrowserState, 'url' | 'externalPage'>) {
  const address = draft ?? bar.entry?.submission.url ?? bar.committed;
  const externalPage = !bar.entry && address === page?.url ? page.externalPage : undefined;
  return { address, externalPage };
}

export function createBrowserAddressNavigation(dispatch: (event: AddressEvent) => void,
  run: (command: NavigationCommand, isCurrent: () => boolean) => Promise<boolean>) {
  let latest: Submission | undefined;
  let version = 0;
  function startCommand() {
    const started = ++version;
    return () => started === version;
  }
  return {
    async navigate(url: string) {
      const submission = latest = { url };
      dispatch({ kind: 'submit', submission });
      const isCurrent = startCommand();
      const ok = await run({ action: 'navigate', url }, isCurrent);
      dispatch({ kind: !ok && isCurrent() ? 'fail' : 'settle', submission });
    },
    async replace(action: Replacement) {
      latest = undefined;
      dispatch({ kind: 'replace' });
      await run({ action }, startCommand());
    },
    async cancel() {
      const submission = latest;
      // Stop may finish before the interrupted Go IPC. Settle its own address
      // only; neither reply can clear a newer submission or an edit draft.
      if (await run({ action: 'cancel' }, startCommand()) && submission) dispatch({ kind: 'settle', submission });
    },
  };
}
