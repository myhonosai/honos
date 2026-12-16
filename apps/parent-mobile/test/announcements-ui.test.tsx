import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ParentApp } from '../src/ParentApp';
import { createParentApi, type ParentApi } from '../src/api/client';
import { createSampleApi } from '../src/sample/sample-api';
import { verifyParentSchoolAnnouncements, verifyParentSchoolAnnouncementsV2 } from '@hon/contracts/school-announcements';
import { NOW } from './fixtures';

const signedOut = { token: async () => null, clear: async () => {}, subscribe: () => () => {} };
const now = () => new Date(NOW);
let n = 0;
const newKey = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const liveApi = createParentApi({ baseUrl: 'https://api.example.test', getToken: async () => null, fetchImpl: jest.fn() });
/** A server without the 0799 v2 read: the app falls back to the 0576 read. */
const oldServer = { announcementsV2: async () => ({ ok: false as const, state: 'unavailable' as const }) };
const id = (i: number) => `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`;

async function openHome(api: ParentApi) {
  await render(<ParentApp api={liveApi} session={signedOut} now={now} newKey={newKey} sampleApi={() => api} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Try with a sample family' }));
  await screen.findByRole('button', { name: 'Open Mia Sample journey' });
}

describe('school announcements on Home', () => {
  it('shows the sample school announcements, pinned first', async () => {
    await openHome(createSampleApi(now));
    expect(await screen.findByText('Announcements')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Pinned announcement, .*: Summer camp sign-up is open/ })).toBeTruthy();
    const first = screen.getByText('Belt testing next Saturday'), second = screen.getByText('Closed Monday for the holiday');
    expect(first).toBeTruthy(); expect(second).toBeTruthy();
  });

  it('shows three, then all on request, and opens one to read it in full', async () => {
    const list = Array.from({ length: 5 }, (_, i) => ({ announcementId: id(i), title: `Note ${i + 1}`, body: `Body ${i + 1}`,
      publishedAt: new Date(Date.parse(NOW) - (i + 1) * 3_600_000).toISOString() }));
    const api = { ...createSampleApi(now), ...oldServer, announcements: async () => ({ ok: true as const, data: verifyParentSchoolAnnouncements({ schoolName: 'Dojo', announcements: list }) }) } as ParentApi;
    await openHome(api);
    expect(await screen.findByText('Note 1')).toBeTruthy();
    expect(screen.getByText('Note 3')).toBeTruthy();
    expect(screen.queryByText('Note 4')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Show all 5 announcements' }));
    expect(screen.getByText('Note 5')).toBeTruthy();
    const card = screen.getByRole('button', { name: /Announcement, .*: Note 1/ });
    expect(card.props.accessibilityState).toMatchObject({ expanded: false });
    await fireEvent.press(card);
    expect(screen.getByRole('button', { name: /Announcement, .*: Note 1/ }).props.accessibilityState).toMatchObject({ expanded: true });
  });

  it('shows no section when nothing is posted or the read fails', async () => {
    const empty = { ...createSampleApi(now), ...oldServer, announcements: async () => ({ ok: true as const, data: verifyParentSchoolAnnouncements({ schoolName: 'Dojo', announcements: [] }) }) } as ParentApi;
    await openHome(empty);
    await screen.findByText('Next class');
    expect(screen.queryByText('Announcements')).toBeNull();
  });

  it('a failed read shows nothing rather than a guess', async () => {
    const failing = { ...createSampleApi(now), ...oldServer, announcements: async () => ({ ok: false as const, state: 'unavailable' as const }) } as ParentApi;
    await openHome(failing);
    await screen.findByText('Next class');
    expect(screen.queryByText('Announcements')).toBeNull();
  });

  it('0799: shows pictures and the pinned mark from the v2 read', async () => {
    const TOKEN = 'b'.repeat(43);
    const v2 = verifyParentSchoolAnnouncementsV2({ schoolName: 'Dojo', announcements: [
      { announcementId: id(20), title: 'Camp', body: 'Sign up', publishedAt: new Date(Date.parse(NOW) - 9 * 3_600_000).toISOString(), pinned: true,
        pictures: [{ url: `https://app.example.test/m/${TOKEN}`, width: 640, height: 480 }] },
      { announcementId: id(21), title: 'Newer', body: 'x', publishedAt: new Date(Date.parse(NOW) - 3_600_000).toISOString(), pinned: false, pictures: [] }] });
    const old = jest.fn(async () => ({ ok: false as const, state: 'unavailable' as const }));
    await openHome({ ...createSampleApi(now), announcementsV2: async () => ({ ok: true as const, data: v2 }), announcements: old } as ParentApi);
    expect(await screen.findByRole('button', { name: /^Pinned announcement, .*: Camp/ })).toBeTruthy();
    expect(screen.getByTestId('announcement-pictures')).toBeTruthy();
    expect(old).not.toHaveBeenCalled();
  });

  it('0799: a signed-out or offline v2 read does not fall back', async () => {
    const old = jest.fn(async () => ({ ok: false as const, state: 'unavailable' as const }));
    await openHome({ ...createSampleApi(now), announcementsV2: async () => ({ ok: false as const, state: 'offline' as const }), announcements: old } as ParentApi);
    await screen.findByText('Next class');
    expect(screen.queryByText('Announcements')).toBeNull();
    expect(old).not.toHaveBeenCalled();
  });
});
