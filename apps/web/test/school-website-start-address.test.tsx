import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { nextWebsiteSlug, startWithAddress, startWithName, startWithSchool, type StartForm } from '../src/components/school-website/start-form';
import { websiteText } from '../src/components/school-website/copy';
import { WebsiteView, type WebsiteViewProps } from '../src/components/school-website/view';

const empty: StartForm = { name: '', slug: '', template: 'MODERN_CLEAN', describe: '' };

it('the temporary web address follows the website name until the person types their own', () => {
  let s = startWithName(empty, 'Summit Martial Arts');
  expect(s.slug).toBe('summit-martial-arts');
  s = startWithName(s, 'Summit Trial');
  expect(s.slug).toBe('summit-trial');
  s = startWithName(s, '   ');
  expect(s.slug).toBe('');
  // Typing an address stops the name from changing it.
  s = startWithAddress(startWithName(empty, 'Test'), 'My-School');
  expect(s).toMatchObject({ slug: 'my-school', slugEdited: true });
  expect(startWithName(s, 'Another name').slug).toBe('my-school');
  // Clearing the address hands it back to the name.
  s = startWithAddress(s, '');
  expect(startWithName(s, 'Tiger Dojo').slug).toBe('tiger-dojo');
});

it('the school name fills an empty form when it arrives late, and never overwrites what the person typed', () => {
  expect(startWithSchool(empty, 'Summit Martial Arts')).toMatchObject({ name: 'Summit Martial Arts', slug: 'summit-martial-arts' });
  // The person already typed a website name (the screenshot case): the address comes from that name.
  expect(startWithSchool({ ...empty, name: 'test' }, 'Summit Martial Arts')).toMatchObject({ name: 'test', slug: 'test' });
  const typed = startWithAddress(empty, 'own-pick');
  expect(startWithSchool(typed, 'Summit Martial Arts')).toMatchObject({ name: 'Summit Martial Arts', slug: 'own-pick' });
  expect(startWithSchool(empty, '')).toEqual(empty);
});

it('a taken address gets a numbered alternative that still fits the address rules', () => {
  expect(nextWebsiteSlug('tiger-dojo')).toBe('tiger-dojo-2');
  expect(nextWebsiteSlug('tiger-dojo-2')).toBe('tiger-dojo-3');
  expect(nextWebsiteSlug('dojo-99')).toBe('dojo-100');
  const long = 'a'.repeat(48);
  const next = nextWebsiteSlug(long);
  expect(next.length).toBeLessThanOrEqual(48);
  expect(next).toMatch(/^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/);
  expect(next.endsWith('-2')).toBe(true);
});

it('the start form says the HON address is free, works right away and can be shared', () => {
  const p = {
    language: 'en', locale: 'en-US', mode: 'modern', waiting: false, concealed: false, hasSchool: true, schoolName: 'Summit',
    read: { state: 'READY', website: null }, draft: null, name: '', dirty: false, start: { ...empty, name: 'Summit', slug: 'summit' },
    choices: { forms: [], bookings: [], campaigns: [] }, tab: 'edit', device: 'desktop', pageSlug: 'home', sectionId: null, confirming: null, note: '',
    outcome: { kind: 'ADDRESS_SUGGESTED', slug: 'summit-2' }, locked: false, canRetry: false, aiPanel: null, origin: 'https://app.myhonos.com', on: {},
  } as unknown as WebsiteViewProps;
  const html = renderToStaticMarkup(<WebsiteView {...p} />);
  expect(html).toContain('https://app.myhonos.com/sites/summit');
  expect(html).toContain(websiteText('en', 'addressHelp', { url: 'https://app.myhonos.com/sites/summit' }).replace(/&/g, '&amp;'));
  expect(websiteText('en', 'addressHelp', { url: 'x' })).toMatch(/free/i);
  expect(html).toContain(websiteText('en', 'addressSuggested', { slug: 'summit-2' }));
  for (const lang of ['ko', 'es'] as const) expect(websiteText(lang, 'addressSuggested', { slug: 'summit-2' })).toContain('summit-2');
});
