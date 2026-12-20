import { forgetPreviewHistory } from './preview-history';

export const generalLayoutKey = (root: string, id: string) => `workspace-general-layout:v1:${JSON.stringify([root, id])}`;

export function forgetGeneralLayout(root: string, id: string) {
  const key = generalLayoutKey(root, id);
  try { localStorage.removeItem(key); } catch { /* The closed screen is no longer listed. */ }
  void forgetPreviewHistory(key).catch(() => {});
}
