import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { SchoolSopDetail, SchoolSopSummary } from '@hon/contracts/school-sops';
import type { StaffApi, StaffCommandFailure, StaffFailureState, StaffSchool } from './api/client';
import { T } from './ui/theme';

/**
 * SOPs (docs/architecture/STAFF_MOBILE_SOPS.md, owner ask 2026-12-05): the location's SOP library on the phone, by
 * category, with the ones the person still has to read first. Reading one shows its full text and "I have read this"
 * for the version on screen. The server decides everything: the library and the read state (school.view), and who may
 * sign (the location's eligible staff). Writing, editing and archiving SOPs stay on the web.
 */
type Failure = Exclude<StaffFailureState, 'signed-out'>;
type ListState = { kind: 'loading' } | { kind: 'failed'; state: Failure } | { kind: 'ready'; sops: SchoolSopSummary[] };
type ReadState = { kind: 'loading' } | { kind: 'failed'; state: Failure } | { kind: 'ready'; sop: SchoolSopDetail };

const NOTES: Record<Failure, string> = {
  'no-staff-access': 'Your role does not include SOPs at this school.',
  unavailable: 'SOPs are not available right now. Try again in a moment.',
  offline: 'You are offline.',
};
const SIGN_NOTES: Record<Exclude<StaffCommandFailure, 'signed-out'>, string> = {
  changed: 'This SOP was just updated. Please read the new version.',
  'no-staff-access': 'Only staff at this school can sign SOPs.',
  rejected: 'This SOP could not be signed. Go back and open it again.',
  unknown: 'We could not confirm that was saved. Try again.',
  offline: 'You are offline. Try again when you are connected.',
};
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
/** Still to read: active, and the current version not acknowledged (a new SOP, or one updated since it was signed). */
export const toRead = (sop: SchoolSopSummary) => sop.status === 'ACTIVE' && sop.acknowledgedAt === null;

/** Active SOPs grouped by category (A to Z), titles A to Z inside each. Archived ones are left out of the app. */
export function byCategory(sops: SchoolSopSummary[]): { category: string; sops: SchoolSopSummary[] }[] {
  const groups = new Map<string, SchoolSopSummary[]>();
  for (const sop of sops) {
    if (sop.status !== 'ACTIVE') continue;
    const list = groups.get(sop.category) ?? [];
    list.push(sop);
    groups.set(sop.category, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([category, list]) => ({ category, sops: list.sort((a, b) => a.title.localeCompare(b.title)) }));
}

export function Sops({ api, school, onSignedOut }: { api: StaffApi; school: StaffSchool; onSignedOut: () => void }) {
  const [list, setList] = useState<ListState>({ kind: 'loading' });
  const [open, setOpen] = useState<string | null>(null);
  const asked = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++asked.current;
    setList({ kind: 'loading' });
    const result = await api.sops(school);
    if (ticket !== asked.current) return;
    if (result.ok) setList({ kind: 'ready', sops: result.data.sops });
    else if (result.state === 'signed-out') onSignedOut();
    else setList({ kind: 'failed', state: result.state });
  }, [api, school, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  if (open) return <SopPage api={api} school={school} sopId={open} onBack={() => { setOpen(null); void load(); }} onSignedOut={onSignedOut} />;
  if (list.kind === 'loading') return <ActivityIndicator accessibilityLabel="Loading SOPs" color={T.ink} />;
  if (list.kind === 'failed') {
    return (
      <View style={[s.card, s.white]}>
        <Text style={s.alert}>{NOTES[list.state]}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void load()} style={s.button}><Text style={s.buttonText}>Try again</Text></Pressable>
      </View>
    );
  }
  const groups = byCategory(list.sops);
  const unread = groups.flatMap(g => g.sops).filter(toRead).length;
  return (
    <View style={s.stack}>
      <View style={[s.card, s.panel]}>
        <Text style={s.panelTitle}>{unread === 0 ? 'You are all caught up' : unread === 1 ? '1 SOP to read' : `${unread} SOPs to read`}</Text>
        <Text style={s.panelMuted}>{unread === 0 ? 'You have read every SOP at this school.' : 'Open each one marked To read and sign it when you are done.'}</Text>
      </View>
      {groups.length === 0 ? <Text style={s.muted}>Your school has not added any SOPs yet.</Text> : null}
      {groups.map(group => (
        <View key={group.category} style={s.group}>
          <Text style={s.section}>{group.category}</Text>
          {group.sops.map(sop => (
            <Pressable key={sop.sopId} accessibilityRole="button" accessibilityLabel={`Open ${sop.title}${toRead(sop) ? ', to read' : ''}`} onPress={() => setOpen(sop.sopId)} style={s.row}>
              <View style={s.grow}>
                <Text style={s.rowName}>{sop.title}</Text>
                <Text style={s.rowMeta}>{sop.acknowledgedAt ? `Read ${day(sop.acknowledgedAt)}` : `Updated ${day(sop.updatedAt)}`}</Text>
              </View>
              {toRead(sop) ? <Text style={s.badge}>To read</Text> : <Text style={s.arrow}>›</Text>}
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

function SopPage({ api, school, sopId, onBack, onSignedOut }: { api: StaffApi; school: StaffSchool; sopId: string; onBack: () => void; onSignedOut: () => void }) {
  const [state, setState] = useState<ReadState>({ kind: 'loading' });
  const [signing, setSigning] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const read = useCallback(async () => {
    setState({ kind: 'loading' });
    const result = await api.sop(school, sopId);
    if (result.ok) setState({ kind: 'ready', sop: result.data.sop });
    else if (result.state === 'signed-out') onSignedOut();
    else setState({ kind: 'failed', state: result.state });
  }, [api, school, sopId, onSignedOut]);
  useEffect(() => { void read(); }, [read]);

  const sign = async () => {
    if (state.kind !== 'ready' || signing) return;
    setSigning(true); setNote(null);
    const result = await api.acknowledgeSop(school, sopId, state.sop.version);
    setSigning(false);
    if (result.ok) { setState({ kind: 'ready', sop: { ...state.sop, acknowledgedAt: result.data.acknowledgedAt } }); return; }
    if (result.state === 'signed-out') { onSignedOut(); return; }
    setNote(SIGN_NOTES[result.state]);
    if (result.state === 'changed') await read();
  };

  const back = (
    <Pressable accessibilityRole="button" accessibilityLabel="Back to SOPs" onPress={onBack} style={s.back}><Text style={s.backText}>‹ SOPs</Text></Pressable>
  );
  if (state.kind === 'loading') return <View style={s.stack}>{back}<ActivityIndicator accessibilityLabel="Loading SOP" color={T.ink} /></View>;
  if (state.kind === 'failed') {
    return (
      <View style={s.stack}>{back}
        <View style={[s.card, s.white]}>
          <Text style={s.muted}>{NOTES[state.state]}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void read()} style={s.button}><Text style={s.buttonText}>Try again</Text></Pressable>
        </View>
      </View>
    );
  }
  const { sop } = state;
  return (
    <View style={s.stack}>
      {back}
      <View style={[s.card, s.panel]}>
        <Text style={s.panelMuted}>{sop.category}</Text>
        <Text style={s.panelTitle}>{sop.title}</Text>
        <Text style={s.panelMuted}>{`Version ${sop.version} · Updated ${day(sop.updatedAt)}`}</Text>
      </View>
      <View style={[s.card, s.white]}>
        <Text style={s.body} selectable>{sop.body}</Text>
      </View>
      {note ? <Text style={s.alert}>{note}</Text> : null}
      {sop.status !== 'ACTIVE' ? <Text style={s.muted}>This SOP has been archived.</Text>
        : sop.acknowledgedAt ? <Text style={s.done}>{`You read this on ${day(sop.acknowledgedAt)}.`}</Text>
          : (
            <Pressable accessibilityRole="button" accessibilityLabel="I have read this" disabled={signing} onPress={() => void sign()} style={[s.button, s.sign, signing && s.disabled]}>
              {signing ? <ActivityIndicator accessibilityLabel="Saving" color={T.ink} /> : <Text style={s.signText}>I have read this</Text>}
            </Pressable>
          )}
    </View>
  );
}

const s = StyleSheet.create({
  stack: { gap: 12 },
  group: { gap: 8 },
  grow: { flex: 1, gap: 2 },
  card: { borderRadius: T.radius.card, padding: 20, gap: 10 },
  white: { backgroundColor: T.card, borderWidth: 1, borderColor: T.line },
  panel: { backgroundColor: T.panel },
  panelTitle: { color: T.panelText, fontFamily: T.serif, fontSize: 26, lineHeight: 32 },
  panelMuted: { color: T.panelMuted, fontSize: 15 },
  section: { color: T.muted, fontSize: 13, fontWeight: '600', marginTop: 4 },
  body: { color: T.ink, fontSize: 16, lineHeight: 24 },
  muted: { color: T.muted, fontSize: 15, lineHeight: 21 },
  done: { color: T.ink, fontSize: 15, fontWeight: '600' },
  alert: { color: T.alert, fontSize: 15 },
  button: { backgroundColor: T.pill, borderRadius: T.radius.pill, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: T.pillText, fontSize: 16, fontWeight: '700' },
  sign: { backgroundColor: T.orbit.lime },
  signText: { color: T.ink, fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: T.card, borderWidth: 1, borderColor: T.line, borderRadius: 18, paddingVertical: 14, paddingHorizontal: 16, gap: 10 },
  rowName: { color: T.ink, fontSize: 17, fontWeight: '600' },
  rowMeta: { color: T.muted, fontSize: 14 },
  badge: { color: T.ink, backgroundColor: T.orbit.lime, fontSize: 13, fontWeight: '700', borderRadius: T.radius.pill, paddingVertical: 4, paddingHorizontal: 10, overflow: 'hidden' },
  arrow: { color: T.muted, fontSize: 24 },
  back: { alignSelf: 'flex-start', paddingVertical: 6 },
  backText: { color: T.ink, fontSize: 16, fontWeight: '700' },
});
