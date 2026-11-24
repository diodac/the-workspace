import { parsePiResponseLink } from '../../shared/desktop-api';
import type { DesktopApi } from '../../shared/desktop-api';

export async function requestPiResponse(api: Pick<DesktopApi, 'previewPiResponse'>, attachment: string, href: string) {
  if (!parsePiResponseLink(href)) return;
  const markdown = await api.previewPiResponse(attachment, href);
  return { href, markdown };
}
