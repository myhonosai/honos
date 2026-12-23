import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEMPLATES, toDefinition } from '../src/components/automations/model';

// 0823 turns these two starters on for new schools from SQL literals; they must stay exactly what the Automations page builds.
const sql = readFileSync(new URL('../../../packages/database/migrations/0823_starter_automations_on_by_default.sql', import.meta.url), 'utf8');
const literal = (kind: string) => {
  const match = new RegExp(`\\('${kind}','([^']+)','((?:[^']|'')+)'::jsonb\\)`).exec(sql);
  if (!match) throw new Error(`no starter for ${kind}`);
  return { name: match[1], definition: JSON.parse(match[2]!.replaceAll("''", "'")) as unknown };
};

describe('starter automations on by default (0823)', () => {
  it('turns on the same no-show and new-lead starters the Automations page offers', () => {
    expect(literal('TRIAL_NO_SHOW')).toEqual({ name: TEMPLATES.NO_SHOW.name, definition: toDefinition(TEMPLATES.NO_SHOW) });
    expect(literal('LEAD_CREATED')).toEqual({ name: TEMPLATES.LEAD_NURTURE.name, definition: toDefinition(TEMPLATES.LEAD_NURTURE) });
  });
});
