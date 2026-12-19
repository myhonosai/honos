import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { Text } from '../ui/text';
import type { FamilySchoolAnnouncementV2, ParentSchoolAnnouncements, ParentSchoolAnnouncementsV2 } from '@hon/contracts/school-announcements';
import type { ParentApi, ParentRead } from '../api/client';
import { Card, Section } from '../ui/parts';
import { space, type, useColors, radius } from '../ui/theme';
import { Icon } from '../ui/icons';

/** How many announcements Home shows before "Show all". */
export const HOME_ANNOUNCEMENTS = 3;

export function announcementDate(iso: string, timeZone: string | null): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  return new Intl.DateTimeFormat('en-US', timeZone ? { ...options, timeZone } : options).format(new Date(iso));
}

/** The 0576 answer in the 0799 shape: nothing pinned, no pictures. */
export function announcementsFrom(older: ParentSchoolAnnouncements): ParentSchoolAnnouncementsV2 {
  return { schoolName: older.schoolName, announcements: older.announcements.map(a => ({ ...a, pinned: false, pictures: [] })) };
}

/**
 * Loads the school's announcements whenever `reload` changes to a new non-null value (each fresh family read); a newer load
 * always wins. 0799: the v2 read (pinned first, pictures); a server without it falls back to the 0576 read.
 */
export function useAnnouncements(api: ParentApi, reload: unknown): ParentRead<ParentSchoolAnnouncementsV2> | null {
  const [read, setRead] = useState<ParentRead<ParentSchoolAnnouncementsV2> | null>(null);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const mine = ++generation.current;
    // A partial ParentApi (test doubles, embedders) without the v2 read is treated as an older server.
    const fresh: ParentRead<ParentSchoolAnnouncementsV2> = typeof api.announcementsV2 === 'function' ? await api.announcementsV2() : { ok: false, state: 'unavailable' };
    let result: ParentRead<ParentSchoolAnnouncementsV2> = fresh;
    if (!fresh.ok && fresh.state !== 'signed-out' && fresh.state !== 'offline') {
      const older = await api.announcements();
      result = older.ok ? { ok: true, data: announcementsFrom(older.data) } : older;
    }
    if (mine === generation.current) setRead(result);
  }, [api]);
  useEffect(() => { if (reload !== null) void load(); return () => { generation.current++; }; }, [load, reload]);
  return read;
}

/**
 * 0576: announcements the school posted from the CRM, newest first (0799: pinned ones first, with their pictures). Only verified data is shown; if the read fails or
 * there is nothing posted, Home shows no section at all rather than a guess. Who posted it is never shown.
 */
export function SchoolAnnouncements({ read, timeZone }: { read: ParentRead<ParentSchoolAnnouncementsV2> | null; timeZone: string | null }) {
  const [all, setAll] = useState(false);
  const c = useColors();
  if (!read || !read.ok || read.data.announcements.length === 0) return null;
  const list = read.data.announcements;
  const shown = all ? list : list.slice(0, HOME_ANNOUNCEMENTS);
  return (
    <View>
      <Section>Announcements</Section>
      {shown.map(a => <Announcement key={a.announcementId} item={a} timeZone={timeZone} />)}
      {list.length > HOME_ANNOUNCEMENTS ? (
        <Pressable accessibilityRole="button" accessibilityLabel={all ? 'Show fewer announcements' : `Show all ${list.length} announcements`} onPress={() => setAll(!all)}
          style={{ paddingVertical: space.sm }}>
          <Text style={{ color: c.accent, fontWeight: '700', fontSize: type.body }}>{all ? 'Show fewer' : `Show all ${list.length}`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Announcement({ item, timeZone }: { item: FamilySchoolAnnouncementV2; timeZone: string | null }) {
  const [open, setOpen] = useState(false);
  const c = useColors();
  const date = announcementDate(item.publishedAt, timeZone);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${item.pinned ? 'Pinned announcement' : 'Announcement'}, ${date}: ${item.title}`} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <Card style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: c.coralSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="megaphone" size={24} color={c.coral} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
            <Text style={{ flex: 1, color: c.text, fontSize: type.title - 2, fontWeight: '800' }}>{item.title}</Text>
            <Text style={{ color: c.muted, fontSize: type.caption }}>{item.pinned ? 'Pinned · ' : ''}{date}</Text>
          </View>
          {item.pictures.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs }} testID="announcement-pictures">
              {(open ? item.pictures : item.pictures.slice(0, 1)).map(p => (
                <Image key={p.url} source={{ uri: p.url }} accessibilityIgnoresInvertColors accessible={false}
                  style={{ width: open ? '100%' : 160, aspectRatio: p.width / p.height, borderRadius: radius.md, backgroundColor: c.coralSoft }} />
              ))}
            </View>
          ) : null}
          <Text style={{ color: c.muted, fontSize: type.body, marginTop: space.xs, lineHeight: type.body * 1.4 }} numberOfLines={open ? undefined : 3}>{item.body}</Text>
        </View>
      </Card>
    </Pressable>
  );
}
