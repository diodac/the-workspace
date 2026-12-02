import { isTerminalKey, type TerminalContext } from '../../shared/desktop-api';
import { parseTerminalLink, type TerminalLink } from '../../shared/workspace-links';
import type { ModuleState } from '../layout/zone-tree';
import { TerminalView } from './terminal-view';

export const terminalObserverTitle = (href: TerminalLink) => `Terminal ${parseTerminalLink(href)?.address ?? ''}`;
const noop = () => {};

export function TerminalObserver({ root, context, href, state, actionsHost, visible }: {
  root: string; context: TerminalContext; href: TerminalLink;
  state?: ModuleState; actionsHost: HTMLElement; visible: boolean;
}) {
  if (!isTerminalKey(state?.source)) return null;
  return <TerminalView root={root} context={context} target={{ kind: 'observe-child', source: state.source, href }}
    visible={visible} actionsHost={actionsHost} piScrollSensitivity={1}
    onAttachmentChange={noop} onClose={noop} onFocusHandled={noop} onOpenHistory={noop} onImageActivate={noop} onCanvasActivate={noop} />;
}
