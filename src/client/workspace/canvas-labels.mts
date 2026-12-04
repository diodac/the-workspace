const labelKey = (label: string) => label.trim().toLowerCase();

export function canvasLabelCatalog(nodes: readonly { labels: readonly string[] }[]) {
  const catalog = new Map<string, string>();
  for (const { labels } of nodes) {
    for (const label of labels) {
      const key = labelKey(label);
      if (key && !catalog.has(key)) catalog.set(key, label.trim());
    }
  }
  return catalog;
}

export function canvasLabelChoices(catalog: ReadonlyMap<string, string>, selected: readonly string[], query: string) {
  const key = labelKey(query);
  const selectedKeys = new Set(selected.map(labelKey));
  // An exact duplicate must not create another chip or auto-select a partial match.
  const alreadyAdded = selectedKeys.has(key);
  const existing = alreadyAdded ? undefined : catalog.get(key);
  const options = alreadyAdded ? [] : [...catalog]
    .filter(([candidate]) => candidate !== key && !selectedKeys.has(candidate) && candidate.includes(key))
    .map(([, label]) => label);
  const newLabel = key && !alreadyAdded && !existing ? query.trim() : null;
  if (existing) options.unshift(existing);
  if (newLabel) options.push(newLabel);
  return { options, newLabel, alreadyAdded };
}
