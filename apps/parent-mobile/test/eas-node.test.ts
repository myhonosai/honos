/** EAS cloud builds must run the CI Node: the security overrides (plist 5, parse5 8, ...) are ESM-only and need require(esm). */
const eas = require('../eas.json') as { build: Record<string, { node?: string }> };

test('every EAS build profile pins Node 22.23.4, the CI version', () => {
  for (const [name, profile] of Object.entries(eas.build)) expect([name, profile.node]).toEqual([name, '22.23.4']);
});
