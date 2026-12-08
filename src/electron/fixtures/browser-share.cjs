const assert = require('node:assert/strict');

async function shareWithOnlyPi(page, trigger) {
  await trigger.click();
  const choices = page.getByRole('dialog', { name: 'Choose Pi terminal' }).getByRole('button');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 1, 'Expected exactly one eligible Pi');
  await choices.first().click();
}

module.exports = { shareWithOnlyPi };
