import React, { type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NO_CONTACT_FILTERS } from '../src/components/people/contacts-http';
// Hooks run by hand so the list can be called as a function (the suite has no DOM).
const hooks = vi.hoisted(() => ({ cells: [] as unknown[], cursor: 0 }));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual, useId: () => 'id', useEffect: () => undefined,
    useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.cells)) hooks.cells[i] = initial; return [hooks.cells[i], (v: unknown) => { hooks.cells[i] = v; }]; },
    useRef: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.cells)) hooks.cells[i] = { current: initial }; return hooks.cells[i]; } };
});
import { ContactsList, SEARCH_PAUSE_MS, type ContactsListProps } from '../src/components/people/contacts-list';

type El = ReactElement<Record<string, any>>;
const all = (n: unknown): El[] => Array.isArray(n) ? n.flatMap(all) : React.isValidElement(n) ? [n as El, ...all((n as El).props.children)] : [];
beforeEach(() => { hooks.cells = []; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('searches once typing pauses, keeping a segment chosen meanwhile; Enter searches at once', () => {
  const onFilters = vi.fn();
  const props = { language: 'en', filters: NO_CONTACT_FILTERS, options: null, selectedId: null, pt: (k: string) => k, onFilters,
    list: { state: 'LOADING' } } as unknown as ContactsListProps;
  const render = (p = props) => { hooks.cursor = 0; return all(ContactsList(p)); };
  const input = () => render().find(e => e.type === 'input' && e.props.name === 'query')!;
  input().props.onChange({ currentTarget: { value: 'av' } });
  input().props.onChange({ currentTarget: { value: 'avery' } });
  render({ ...props, filters: { ...NO_CONTACT_FILTERS, segment: 'TRIAL' } }); // a chip pressed while typing
  vi.advanceTimersByTime(SEARCH_PAUSE_MS - 1);
  expect(onFilters).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onFilters).toHaveBeenCalledTimes(1);
  expect(onFilters.mock.calls[0]![0]).toMatchObject({ query: 'avery', segment: 'TRIAL' });
  input().props.onChange({ currentTarget: { value: 'sam' } });
  const form = render().find(e => e.type === 'form')!;
  vi.stubGlobal('FormData', class { get() { return 'sam'; } });
  form.props.onSubmit({ preventDefault: () => undefined, currentTarget: {} });
  vi.advanceTimersByTime(SEARCH_PAUSE_MS);
  expect(onFilters).toHaveBeenCalledTimes(2); // the pending pause was dropped by Enter
});
