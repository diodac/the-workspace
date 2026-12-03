const richTags = new Set([
  'a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'li', 'ol', 'p', 'pre', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
]);

export function markdownClipboardHtml(article: HTMLElement, range: Range): string {
  const container = article.ownerDocument.createElement('div');
  let content: Node = range.cloneContents();
  const common = range.commonAncestorContainer;
  // cloneContents leaves out the shared ancestors, including a link or bold span
  // when the user selects only part of its text.
  for (let element = common instanceof Element ? common : common.parentElement;
    element && element !== article; element = element.parentElement) {
    const wrapper = element.cloneNode(false);
    wrapper.appendChild(content);
    content = wrapper;
  }
  container.append(content);

  // Export semantic HTML rather than the app's theme, review marks or table controls.
  for (const element of container.querySelectorAll('*')) {
    if (!container.contains(element)) continue;
    if (!(element instanceof HTMLElement) || element.matches('[aria-hidden="true"], [role="status"]')) {
      element.remove();
    } else if (element instanceof HTMLImageElement) {
      element.replaceWith(element.alt);
    } else if (element instanceof HTMLInputElement && element.type === 'checkbox') {
      element.replaceWith(element.checked ? '☑' : '☐');
    } else if (!richTags.has(element.localName)) {
      element.replaceWith(...element.childNodes);
    } else {
      for (const { name } of [...element.attributes]) {
        if (element.localName === 'a' && (name === 'href' || name === 'title')) continue;
        if (element.localName === 'ol' && name === 'start') continue;
        element.removeAttribute(name);
      }
    }
  }
  return container.innerHTML;
}
