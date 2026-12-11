import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const shell = vi.hoisted(() => ({ school: null as null | { organizationId: string; schoolId: string } }));
vi.mock('../src/components/school-shell/page-school', () => ({ useShellSchool: () => shell.school, useShellSchoolInto: () => shell.school, ManualSchoolFields: ({ children }: { children?: unknown }) => children }));
vi.mock('../src/components/school-calendar/calendar', async () => {
  const { createElement } = await import('react');
  return { SchoolCalendar: ({ addSignal }: { addSignal?: number }) => createElement('p', { 'data-add-signal': addSignal ?? 0 }) };
});

import { ClassSessionWorkbench, SHELL_ADD_CLASS_HREF } from '../src/components/class-session-workbench';
import { SchoolSchedulePage } from '../src/components/school-calendar/schedule-page';
import { STEP_HREF } from '../src/components/school-onboarding/plan';

describe('Adding a class from the school shell', () => {
  it('sends the old ID form to the calendar add form inside the shell, with no Program UUID box', () => {
    shell.school = { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' };
    const html = renderToStaticMarkup(<ClassSessionWorkbench />);
    expect(SHELL_ADD_CLASS_HREF).toBe('/staff/schedule?add=class');
    expect(html).toContain('href="/staff/schedule?add=class"');
    expect(html).not.toContain('UUID'); expect(html).not.toContain('UTC');
    shell.school = null;
    expect(renderToStaticMarkup(<ClassSessionWorkbench />)).toContain('Program UUID');
  });

  it('opens the calendar add form once when the link asks for it, and not otherwise', () => {
    expect(renderToStaticMarkup(<SchoolSchedulePage initialAdd />)).toContain('data-add-signal="1"');
    expect(renderToStaticMarkup(<SchoolSchedulePage />)).toContain('data-add-signal="0"');
    const route = readFileSync('src/app/staff/schedule/page.tsx', 'utf8');
    expect(route).toContain("initialTab={query.add === 'class' ? 'calendar' : parseCalendarTab(query.tab)}");
    expect(route).toContain("initialAdd={query.add === 'class'}");
  });

  it('points the setup checklist "Add your classes" step at the calendar add form', () => {
    expect(STEP_HREF.CLASS_SCHEDULE).toBe('/staff/schedule?add=class');
  });
});
