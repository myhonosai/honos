import { describe, expect, it } from 'vitest';
import { automationTextOk, schoolBlastTextOk, schoolContactFieldDisplay, schoolTemplateUnknownTags, validateSchoolContactQuery } from '@hon/contracts';
import { emptyContactTags, fieldTag, fieldTagKeys, fillMergeTags, unknownMergeTags } from '../src/components/comms-kit/merge-tags';
import { NO_CONTACT_FILTERS, contactFiltersOk, contactQuery } from '../src/components/people/contacts-http';
import { loadContactFieldTagValues } from '../src/components/family-messages/compose-http';
import type { SchoolContactField } from '@hon/contracts';

// 0804 (David, 2026-12-16 "make both"): contact custom fields as {{field.<key>}} merge tags and as a contacts list filter.
const base = { first_name: 'Ana', last_name: 'Rivera', school_name: 'Sunrise Dojo', staff_name: '' };
const field = (key: string, kind: SchoolContactField['kind'], choices: string[] = []): SchoolContactField =>
  ({ fieldId: `00000000-0000-4000-8000-0000000000${String(key.length).padStart(2, '0')}`, key, label: key, kind, choices, position: 1, archived: false, version: 1 });

describe('custom field merge tags', () => {
  it('writes a field tag as {{field.<key>}} and lists the keys a text uses once each', () => {
    expect(fieldTag('shirt_size')).toBe('{{field.shirt_size}}');
    expect(fieldTagKeys('Hi {{field.shirt_size}} {{ field.shirt_size }} {{field.start}} {{field.Bad}} {{first_name}}')).toEqual(['shirt_size', 'start']);
  });
  it('fills field tags from the contact values; a missing key fills as nothing', () => {
    expect(fillMergeTags('{{first_name}}: {{field.shirt_size}}|{{ field.start }}|{{field.nope}}', base, { shirt_size: 'M', start: 'Sep 1, 2026' }))
      .toBe('Ana: M|Sep 1, 2026|');
  });
  it('leaves field tags as written when no field values were given (group sends fill on the server)', () => {
    expect(fillMergeTags('{{field.shirt_size}}', base)).toBe('{{field.shirt_size}}');
  });
  it('accepts a field tag of the key shape and refuses others', () => {
    expect(unknownMergeTags('{{field.shirt_size}} {{ field.a1_b }}')).toEqual([]);
    expect(unknownMergeTags('{{field.Shirt}} {{field.}} {{field.1a}} {{fields.x}}')).toEqual(['{{field.Shirt}}', '{{field.}}', '{{field.1a}}', '{{fields.x}}']);
  });
  it('warns about field tags that are empty for this contact', () => {
    expect(emptyContactTags('{{field.shirt_size}} {{field.start}} {{belt}}', { belt: 'Yellow' }, { shirt_size: 'M' })).toEqual(['field.start']);
  });
  it('shows values as the database does: Yes/No, dates in words, text as saved', () => {
    expect(schoolContactFieldDisplay('YES_NO', 'YES')).toBe('Yes');
    expect(schoolContactFieldDisplay('YES_NO', 'NO')).toBe('No');
    expect(schoolContactFieldDisplay('DATE', '2026-09-01')).toBe('Sep 1, 2026');
    expect(schoolContactFieldDisplay('DATE', '2025-12-31')).toBe('Dec 31, 2025');
    expect(schoolContactFieldDisplay('NUMBER', '9.5')).toBe('9.5');
    expect(schoolContactFieldDisplay('TEXT', null)).toBe('');
  });
  it('the blast, template and automation checks accept field tags', () => {
    expect(schoolBlastTextOk('Size {{field.shirt_size}}', 1, 100)).toBe(true);
    expect(schoolBlastTextOk('Size {{field.Shirt}}', 1, 100)).toBe(false);
    expect(schoolTemplateUnknownTags('Size {{ field.shirt_size }}')).toEqual([]);
    expect(schoolTemplateUnknownTags('Size {{field.}}')).toEqual(['{{field.}}']);
    expect(automationTextOk('Size {{field.shirt_size}}', 1, 100)).toBe(true);
    expect(automationTextOk('Size {{field.x-y}}', 1, 100)).toBe(false);
  });
  it('reads one contact values and keys them by field in display form', async () => {
    const fields = [field('shirt', 'CHOICE', ['S', 'M']), field('start_day', 'DATE'), field('photo', 'YES_NO')];
    const api = { values: async () => ({ personId: 'p', version: 3, values: [
      { fieldId: fields[0]!.fieldId, key: 'shirt', value: 'M' }, { fieldId: fields[1]!.fieldId, key: 'start_day', value: '2026-09-01' },
      { fieldId: fields[2]!.fieldId, key: 'photo', value: 'NO' }, { fieldId: 'x', key: 'retired', value: 'z' }] }) };
    const scope = { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' };
    const out = await loadContactFieldTagValues(scope, '33333333-3333-4333-8333-333333333333', fields, api);
    expect(out).toEqual({ shirt: 'M', start_day: 'Sep 1, 2026', photo: 'No' });
    expect(await loadContactFieldTagValues(scope, '33333333-3333-4333-8333-333333333333', fields, { values: async () => { throw new Error('no'); } })).toBeNull();
  });
});

describe('custom field list filter', () => {
  const id = '44444444-4444-4444-8444-444444444444';
  it('sends fieldId, and fieldValue only when one is set', () => {
    expect(contactQuery({ ...NO_CONTACT_FILTERS, fieldId: id }, false)).toEqual({ fieldId: id });
    expect(contactQuery({ ...NO_CONTACT_FILTERS, fieldId: id, fieldValue: ' M ' }, false)).toEqual({ fieldId: id, fieldValue: 'M' });
    expect(contactQuery({ ...NO_CONTACT_FILTERS, fieldValue: 'M' }, false)).toEqual({});
  });
  it('the closed query refuses a value without a field, braces, or a field that is not an id', () => {
    expect(() => validateSchoolContactQuery({ fieldValue: 'M' })).toThrow();
    expect(() => validateSchoolContactQuery({ fieldId: id, fieldValue: '{{x}}' })).toThrow();
    expect(() => validateSchoolContactQuery({ fieldId: 'shirt' })).toThrow();
    expect(validateSchoolContactQuery({ fieldId: id.toUpperCase(), fieldValue: 'Yes' })).toEqual({ fieldId: id, fieldValue: 'Yes' });
    expect(contactFiltersOk({ ...NO_CONTACT_FILTERS, fieldId: id, fieldValue: 'x'.repeat(201) })).toBe(false);
  });
});
