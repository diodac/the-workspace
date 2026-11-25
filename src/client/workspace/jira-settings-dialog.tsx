import { useEffect, useRef, useState } from 'react';
import type { JiraSettings } from '../../shared/jira-config';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, useDialogReturnFocus } from '../ui/shadcn/dialog';
import { displayError } from './display-error';

const tokenPage = 'https://id.atlassian.com/manage-profile/security/api-tokens';
const fieldClass = 'rounded-md border border-border bg-background px-2 py-1.5 text-foreground focus-visible:outline-ring';
const blank: JiraSettings = { site: '', email: '', tokenType: 'scoped' };

export function JiraSettingsDialog({ onClose }: { onClose(): void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const { rememberFocus, onCloseAutoFocus } = useDialogReturnFocus();
  const [fields, setFields] = useState(blank);
  const [token, setToken] = useState('');
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    void window.workspace.getJiraSettings().then(settings => {
      if (current && settings) { setFields(settings); setConfigured(true); }
    }, failure => {
      if (current) { setError(displayError(failure)); setConfigured(true); }
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  async function apply(action: () => Promise<unknown>) {
    if (busy || loading) return;
    setBusy(true);
    setError(undefined);
    try { await action(); onClose(); }
    catch (failure) { setError(displayError(failure)); }
    finally { setToken(''); setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent appearance="desktop" showCloseButton={false} aria-modal="true"
      className="max-h-[calc(100%-2rem)] w-[min(30rem,calc(100%-2rem))] overflow-y-auto p-5"
      onPointerDownOutside={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
      onOpenAutoFocus={event => {
        rememberFocus();
        event.preventDefault();
        cancel.current?.focus();
      }} onCloseAutoFocus={onCloseAutoFocus}>
      <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void apply(() => window.workspace.saveJiraSettings({ ...fields, apiToken: token })); }}>
        <div>
          <p className="text-xs text-muted-foreground">Settings / Integrations</p>
          <DialogTitle className="text-base/6 font-semibold">Jira Cloud</DialogTitle>
          <DialogDescription className="mt-1">Sync task status tags in the background. This does not change issues in Jira.</DialogDescription>
        </div>
        {loading && <p role="status" className="text-sm">Loading Jira settings…</p>}
        <fieldset disabled={loading || busy} className="grid min-w-0 gap-3">
          <label className="grid gap-1 text-sm">Jira site URL
            <input className={fieldClass} type="url" required maxLength={265} placeholder="https://your-site.atlassian.net" value={fields.site}
              onChange={event => setFields({ ...fields, site: event.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">Atlassian account email
            <input className={fieldClass} type="email" required maxLength={320} value={fields.email}
              onChange={event => setFields({ ...fields, email: event.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">API token type
            <select className={fieldClass} value={fields.tokenType}
              onChange={event => setFields({ ...fields, tokenType: event.target.value === 'unscoped' ? 'unscoped' : 'scoped' })}>
              <option value="scoped">With scopes (recommended)</option>
              <option value="unscoped">Without scopes</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">API token
            <input className={fieldClass} type="password" autoComplete="off" required maxLength={4096} value={token}
              placeholder={configured ? 'Enter a token to replace the saved credentials' : undefined}
              onChange={event => setToken(event.target.value)} />
          </label>
          <p className="text-xs text-muted-foreground">Your token is protected by macOS Keychain.{' '}
            <Button type="button" variant="link" size="compact" className="h-auto rounded-none border-0 p-0 font-normal text-inherit underline"
              onClick={() => void window.workspace.openWebLink(tokenPage).catch(failure => setError(displayError(failure)))}>
              Manage Atlassian API tokens
            </Button>
          </p>
        </fieldset>
        {error && <p role="alert" className="text-sm">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 *:h-[26px]">
          {configured && <Button type="button" variant="compact-outline" size="compact" className="mr-auto" disabled={busy || loading}
            onClick={() => void apply(window.workspace.removeJiraSettings)}>Disconnect Jira</Button>}
          <DialogClose asChild><Button ref={cancel} type="button" variant="compact-outline" size="compact" disabled={busy}>Cancel</Button></DialogClose>
          <Button type="submit" variant="compact-outline" size="compact" disabled={busy || loading || !token.trim()}>{busy ? 'Working…' : 'Save Jira settings'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
