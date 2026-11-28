const FIELD_TITLES = { epic: 'epic_title', 'jira.epic': 'jira.epic_title', 'jira.initiative': 'jira.initiative_title' };

function getField(data, field) {
  if (Object.hasOwn(data, field)) return data[field];
  return field.split('.').reduce((value, key) => value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : null, data);
}

/** Resolve each slash-separated group component before building its identity. */
export function resolveTaskGroup({ group, data = {} }) {
  if (group == null) return null;
  if (typeof group !== 'string') throw new Error('Invalid group: expected a string.');
  const specification = group.trim();
  if (!specification) return null;
  const parts = /^https?:\/\//i.test(specification) ? [specification] : specification.split('/');
  if (parts.length > 1) {
    if (parts.some((part) => !part.trim())) throw new Error('Invalid group: empty path component.');
    const levels = parts.map((part) => resolveTaskGroup({ group: part, data }));
    if (levels.some((level) => !level)) return null;
    return { id: JSON.stringify(levels.map((level) => level.id)), label: levels.map((level) => level.label).join(' / '), field: null, levels };
  }
  if (!specification.startsWith('$')) return { id: specification, label: specification, field: null };

  const field = specification.slice(1);
  if (!field || field === 'group') throw new Error('Invalid group: a field reference must name another front-matter field.');
  const value = getField(data, field);
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  if (!['string', 'number', 'boolean'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new Error(`Invalid group: field "${field}" must contain text, a finite number or a boolean.`);
  }
  const id = String(value).trim();
  const titleField = Object.hasOwn(FIELD_TITLES, field) ? FIELD_TITLES[field] : null;
  const title = titleField ? getField(data, titleField) : null;
  return { id, label: typeof title === 'string' && title.trim() ? title.trim() : id, field };
}
