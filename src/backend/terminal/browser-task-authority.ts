import { sameBrowserTaskDirectory, type BrowserLaunchEnd, type BrowserPiEndpoint, type BrowserTaskDirectory } from '../../shared/browser';

const launchLimit = 128;
type Ended = (reason?: BrowserLaunchEnd) => void;
type TaskBinding = {
  root: string; taskId: string; endpoint: BrowserPiEndpoint; invalidated?: true;
  listeners: Set<Ended>; stop?: () => void;
};

// Pins belong to the live launch, not its activity observation, window, or
// Browser grant. Do not evict an unconfirmed live (even invalidated) launch.
export function createBrowserTaskAuthority(watch: (endpoint: BrowserPiEndpoint, ended: Ended) => () => void,
  scopeChanged?: (root: string, taskId: string, directory: BrowserTaskDirectory) => void) {
  const bindings = new Map<string, TaskBinding>();
  let revision = Symbol();
  const keyOf = ({ coreId, address, path }: BrowserPiEndpoint) => JSON.stringify([coreId, address, path]);

  function retire(key: string, binding: TaskBinding, reason?: BrowserLaunchEnd) {
    if (bindings.get(key) !== binding) return;
    bindings.delete(key);
    revision = Symbol();
    binding.stop?.();
    const listeners = [...binding.listeners];
    binding.listeners.clear();
    for (const listener of listeners) listener(reason);
  }

  return {
    revision: () => revision,
    bind(root: string, taskId: string, endpoint: BrowserPiEndpoint) {
      const directory = endpoint.taskDirectory;
      if (!directory) return false;
      const key = keyOf(endpoint);
      const previous = bindings.get(key);
      if (previous) {
        if (previous.root !== root || previous.taskId !== taskId || previous.invalidated) return false;
        if (!sameBrowserTaskDirectory(previous.endpoint.taskDirectory, directory)) {
          previous.invalidated = true;
          scopeChanged?.(root, taskId, directory);
          return false;
        }
        return true;
      }
      if (bindings.size >= launchLimit) return false;
      const binding: TaskBinding = { root, taskId, endpoint, listeners: new Set() };
      bindings.set(key, binding);
      try { binding.stop = watch(endpoint, reason => retire(key, binding, reason)); }
      catch {
        // If a watcher cannot be installed, do not repin on another attempt.
        binding.invalidated = true;
        return false;
      }
      if (bindings.get(key) === binding) return true;
      binding.stop();
      return false;
    },
    allows(root: string, taskId: string, endpoint: BrowserPiEndpoint) {
      const binding = bindings.get(keyOf(endpoint));
      return !!binding && !binding.invalidated && binding.root === root && binding.taskId === taskId
        && sameBrowserTaskDirectory(binding.endpoint.taskDirectory, endpoint.taskDirectory);
    },
    taskIds(root: string) {
      return new Set([...bindings.values()].filter(binding => binding.root === root).map(binding => binding.taskId));
    },
    noteDirectory(root: string, taskId: string, directory: BrowserTaskDirectory | undefined) {
      if (!directory) return; // Temporary ineligibility does not change the pin.
      for (const binding of bindings.values()) {
        if (binding.root === root && binding.taskId === taskId && !sameBrowserTaskDirectory(binding.endpoint.taskDirectory, directory)) {
          binding.invalidated = true;
        }
      }
    },
    watch(endpoint: BrowserPiEndpoint, ended: Ended) {
      const binding = bindings.get(keyOf(endpoint));
      if (!binding || !sameBrowserTaskDirectory(binding.endpoint.taskDirectory, endpoint.taskDirectory)) return;
      binding.listeners.add(ended);
      return () => { binding.listeners.delete(ended); };
    },
    retireCore(coreId: string) {
      for (const [key, binding] of bindings) if (binding.endpoint.coreId === coreId) retire(key, binding, 'core-mismatch');
    },
  };
}
