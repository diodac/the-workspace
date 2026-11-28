/** Tags stay strings on disk. The first colon separates an optional type. */
export function normalizeTaskTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags)) throw new Error('Invalid tags: expected a list of strings.');
  return [...new Set(tags.map((tag) => {
    if (typeof tag !== 'string' || /[\x00-\x1f\x7f]/.test(tag)) throw new Error('Invalid tag: expected non-empty text on one line.');
    const separator = tag.indexOf(':');
    if (separator < 0) {
      if (!tag.trim()) throw new Error('Invalid tag: value is empty.');
      return tag.trim();
    }
    const type = tag.slice(0, separator).trim();
    const value = tag.slice(separator + 1).trim();
    if (!type || !value) throw new Error('Invalid tag: use value or type:value.');
    return `${type}:${value}`;
  }))];
}
