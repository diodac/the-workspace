import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasLabelCatalog, canvasLabelChoices } from './canvas-labels.mts';

const catalog = canvasLabelCatalog([
  { labels: ['Service', ' Legacy ', 'Legacy'] },
  { labels: ['Database', 'SERVICE', 'Service mesh', '  '] },
]);

test('canvas label suggestions are unique across nodes and filter without changing stored labels', () => {
  const selected = [' Legacy ', 'Legacy'];
  assert.deepEqual(canvasLabelChoices(catalog, selected, '').options, ['Service', 'Database', 'Service mesh']);
  assert.deepEqual(canvasLabelChoices(catalog, selected, ' Mesh ').options, ['Service mesh', 'Mesh']);
  assert.deepEqual(selected, [' Legacy ', 'Legacy']);
});

test('canvas labels reuse exact matches, offer trimmed new labels and do not duplicate selected labels', () => {
  assert.deepEqual(canvasLabelChoices(catalog, [], '  service  '), {
    options: ['Service', 'Service mesh'], newLabel: null, alreadyAdded: false,
  });
  assert.deepEqual(canvasLabelChoices(catalog, ['Service'], ' SERVICE '), {
    options: [], newLabel: null, alreadyAdded: true,
  });
  assert.deepEqual(canvasLabelChoices(catalog, ['Service'], '  Queue Label  '), {
    options: ['Queue Label'], newLabel: 'Queue Label', alreadyAdded: false,
  });
  assert.equal(canvasLabelChoices(catalog, [], '   ').newLabel, null);
});
