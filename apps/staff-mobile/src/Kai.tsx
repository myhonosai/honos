import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { TeachingCurriculumOption, TeachingInvocationView } from '@hon/contracts/teaching-assistant';
import type { StaffApi, StaffCommandFailure, StaffFailureState, StaffSchool } from './api/client';
import { KAI_BRIEF_MAX, kaiCanTryAgain, kaiReason, kaiStatus } from './api/kai';
import { T } from './ui/theme';

/**
 * Kai in the HON tab (docs/architecture/STAFF_MOBILE_KAI.md): pick one of the school's published curricula, say what
 * you need, and Kai drafts a lesson outline. The draft waits for another staff member's approval (on the web), then
 * this person saves it to the Teaching studio. Kai never records progress, ranks or test results. A request whose
 * outcome is not known keeps its key, so asking again cannot run it twice.
 */
type Load = { kind: 'loading' } | { kind: 'failed'; state: Exclude<StaffFailureState, 'signed-out'> } | { kind: 'ready'; curricula: TeachingCurriculumOption[] };

const NOTES: Record<Exclude<StaffCommandFailure, 'signed-out'>, string> = {
  'no-staff-access': 'Kai is not available for your role at this school. Your owner can turn Kai on for you.',
  changed: 'Something changed. Tap Refresh.',
  rejected: 'Kai could not take that. Remove names, phone numbers, emails or links and try again.',
  unknown: 'Not sure it went through. Tap the button again to retry safely.',
  offline: 'You are offline. Try again when you are connected.',
};
const LOAD_NOTES: Record<Exclude<StaffFailureState, 'signed-out'>, string> = {
  'no-staff-access': 'Kai is not available for your role at this school. Your owner can turn Kai on for you.',
  unavailable: 'Kai is not available right now. Try again in a moment.',
  offline: 'You are offline.',
};

export function Kai({ api, school, newKey, onSignedOut }: { api: StaffApi; school: StaffSchool; newKey: () => string; onSignedOut: () => void }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [curriculumId, setCurriculumId] = useState<string | null>(null);
  const [brief, setBrief] = useState('');
  const [draft, setDraft] = useState<TeachingInvocationView | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The key for the request now on screen: reused while the same curriculum and brief are retried.
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const inFlight = useRef(false);

  const read = useCallback(async () => {
    setLoad({ kind: 'loading' });
    const result = await api.kaiCurricula(school);
    if (result.ok) { setLoad({ kind: 'ready', curricula: result.data }); setCurriculumId(id => (id && result.data.some(c => c.id === id) ? id : result.data[0]?.id ?? null)); }
    else if (result.state === 'signed-out') onSignedOut();
    else setLoad({ kind: 'failed', state: result.state });
  }, [api, school, onSignedOut]);
  useEffect(() => { void read(); }, [read]);

  /** One request at a time; a failure other than unknown/offline forgets the key. */
  const run = async (work: () => Promise<{ ok: true; data: TeachingInvocationView } | { ok: false; state: StaffCommandFailure | StaffFailureState }>, keep?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setNote(null);
    try {
      const result = await work();
      if (result.ok) { setDraft(result.data); keep?.(); return; }
      if (result.state === 'signed-out') { onSignedOut(); return; }
      if (result.state !== 'unknown' && result.state !== 'offline') pending.current = null;
      setNote(result.state === 'unavailable' ? LOAD_NOTES.unavailable : NOTES[result.state]);
    } finally { inFlight.current = false; setBusy(false); }
  };

  const ask = () => {
    if (!curriculumId) return;
    const signature = `${curriculumId}|${brief.trim()}`;
    if (pending.current?.signature !== signature) pending.current = { signature, key: newKey() };
    const key = pending.current.key;
    return run(() => api.kaiAsk(school, curriculumId, brief, key), () => { pending.current = null; });
  };

  if (load.kind === 'loading') return <ActivityIndicator accessibilityLabel="Loading Kai" color={T.ink} />;
  if (load.kind === 'failed') {
    return (
      <View style={[s.card, s.white]}>
        <Text style={s.muted}>{LOAD_NOTES[load.state]}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void read()} style={s.button}><Text style={s.buttonText}>Try again</Text></Pressable>
      </View>
    );
  }
  if (!load.curricula.length) {
    return (
      <View style={[s.card, s.white]}>
        <Text style={s.cardTitle}>No published curricula yet</Text>
        <Text style={s.muted}>Kai writes lessons from your school's curriculum. Publish one in the Curriculum library on the web first.</Text>
      </View>
    );
  }
  const status = draft ? kaiStatus(draft.status) : null;
  const reason = draft ? kaiReason(draft.reason) : null;
  return (
    <View style={s.stack}>
      <View style={[s.card, s.white]}>
        <Text style={s.label}>Curriculum</Text>
        <View style={s.strip}>
          {load.curricula.map(c => (
            <Pressable key={c.id} accessibilityRole="button" accessibilityLabel={`Curriculum ${c.name}`} accessibilityState={{ selected: c.id === curriculumId }}
              onPress={() => { setCurriculumId(c.id); setDraft(null); }} style={[s.pill, c.id === curriculumId && s.pillOn]}>
              <Text style={[s.pillText, c.id === curriculumId && s.pillTextOn]}>{c.name}</Text>
            </Pressable>
          ))}
        </View>
        <TextInput accessibilityLabel="What Kai should focus on" placeholder="For example: a 45-minute class for beginners" placeholderTextColor={T.muted}
          value={brief} onChangeText={setBrief} multiline maxLength={KAI_BRIEF_MAX} style={s.input} />
        <Text style={s.hint}>Optional. Do not include student names or personal information.</Text>
        {note ? <Text style={s.alert}>{note}</Text> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Write the draft" disabled={busy || !curriculumId} onPress={() => void ask()}
          style={[s.button, (busy || !curriculumId) && s.disabled]}>
          {busy ? <ActivityIndicator accessibilityLabel="Kai is working" color={T.pillText} /> : <Text style={s.buttonText}>Write the draft</Text>}
        </Pressable>
      </View>
      {draft && status ? (
        <View style={[s.card, s.white]}>
          <Text style={s.from}>Kai</Text>
          <Text style={s.cardTitle}>{status.title}</Text>
          <Text style={s.muted}>{status.detail}</Text>
          {reason ? <Text style={s.muted}>{reason}</Text> : null}
          {draft.draft ? (
            <View style={s.gap}>
              <Text style={s.draftTitle}>{draft.draft.title}</Text>
              <Text style={s.answer}>{draft.draft.content}</Text>
            </View>
          ) : null}
          <View style={s.row}>
            <Pressable accessibilityRole="button" accessibilityLabel="Refresh" disabled={busy} onPress={() => void run(() => api.kaiRead(school, draft.id))} style={[s.quiet, busy && s.disabled]}>
              <Text style={s.quietText}>Refresh</Text>
            </Pressable>
            {kaiCanTryAgain(draft.status) ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Try again" disabled={busy} onPress={() => void run(() => api.kaiRetry(school, draft.id))} style={[s.quiet, busy && s.disabled]}>
                <Text style={s.quietText}>Try again</Text>
              </Pressable>
            ) : null}
          </View>
          {draft.status === 'AWAITING_APPROVAL' ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Save to Teaching studio" disabled={busy} onPress={() => void run(() => api.kaiSave(school, draft.id))} style={[s.button, busy && s.disabled]}>
              <Text style={s.buttonText}>Save to Teaching studio (after approval)</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  stack: { gap: 16 },
  gap: { gap: 8 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  card: { borderRadius: T.radius.card, padding: 20, gap: 12 },
  white: { backgroundColor: T.card, borderWidth: 1, borderColor: T.line },
  cardTitle: { color: T.ink, fontFamily: T.serif, fontSize: 22 },
  label: { color: T.muted, fontSize: 13, fontWeight: '600' },
  muted: { color: T.muted, fontSize: 15, lineHeight: 21 },
  alert: { color: T.alert, fontSize: 14, lineHeight: 20 },
  hint: { color: T.muted, fontSize: 13 },
  from: { color: T.muted, fontSize: 13, fontWeight: '600' },
  draftTitle: { color: T.ink, fontSize: 17, fontWeight: '700' },
  answer: { color: T.ink, fontSize: 16, lineHeight: 23 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: { borderRadius: T.radius.pill, paddingVertical: 8, paddingHorizontal: 14, backgroundColor: T.soft },
  pillOn: { backgroundColor: T.pill },
  pillText: { color: T.ink, fontSize: 15, fontWeight: '600' },
  pillTextOn: { color: T.pillText },
  input: { minHeight: 80, color: T.ink, fontSize: 16, lineHeight: 22, backgroundColor: T.soft, borderRadius: 16, padding: 14, textAlignVertical: 'top' },
  button: { backgroundColor: T.pill, borderRadius: T.radius.pill, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: T.pillText, fontSize: 16, fontWeight: '700' },
  quiet: { borderRadius: T.radius.pill, paddingVertical: 10, paddingHorizontal: 16, borderWidth: 1, borderColor: T.line, backgroundColor: T.card },
  quietText: { color: T.ink, fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.5 },
});
