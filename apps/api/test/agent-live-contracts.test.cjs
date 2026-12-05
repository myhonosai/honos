'use strict';
// 0742 Gemini Live calls: HQ knows the new spend agent in its queue, its usage and its labels (the API routes come in L2).
const test = require('node:test');
const assert = require('node:assert/strict');

test('HQ knows Gemini Live calls as AGENT_LIVE: queue, usage and a label in each language', () => {
  const { AI_UNKNOWN_AGENTS, AI_USAGE_AGENTS, validateAiUnknownAgent } = require('@hon/contracts');
  assert.equal(validateAiUnknownAgent('AGENT_LIVE'), 'AGENT_LIVE');
  assert.ok(AI_UNKNOWN_AGENTS.includes('AGENT_LIVE') && AI_USAGE_AGENTS.includes('AGENT_LIVE'));
  assert.ok(AI_USAGE_AGENTS.indexOf('AGENT_LIVE') < AI_USAGE_AGENTS.indexOf('UNATTRIBUTED'));
  assert.throws(() => validateAiUnknownAgent('AGENT_VIDEO'));
  const copy = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../web/src/components/hq-ai-control/copy.ts'), 'utf8');
  assert.equal(copy.match(/a_AGENT_LIVE: '/g).length, 3, 'a label in each of the three languages');
});
