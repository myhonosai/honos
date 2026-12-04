import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { HonAskFailure, StaffApi, StaffFailureState, StaffSchool } from './api/client';
import { AGENT_NAMES, QUESTION_MAX, turnNote, type AskableAgent, type MyAgents } from './api/hon';
import { Kai } from './Kai';
import { T } from './ui/theme';
import { spokenAnswer, StaffVoiceContext, TALK_LIMIT, TALK_PAUSED, VOICE_HINTS, VOICE_NOTE, VOICE_PRIVACY } from './voice/voice';

/**
 * S2 HON tab (docs/architecture/STAFF_MOBILE_HON.md): ask HON or one of the analysis agents a question about the
 * school. Which agents show is the server's answer (the owner's switches and each agent's own permission); a hidden
 * agent is never the protection, the server refuses it too. One conversation per visit; nothing here drafts, sends or
 * changes anything. A question whose outcome is not known keeps its key, so asking again cannot run it twice.
 *
 * Voice chat (STAFF_MOBILE_VOICE.md), when the phone supplies voice: tap Talk and speak; the question is asked exactly
 * like a typed one, the answer is read aloud in the agent's own voice, and then the microphone opens again for the next
 * question, like a phone call. It ends when the person goes quiet, taps End, switches agent, leaves the tab, a question
 * fails, or after TALK_LIMIT questions in a row. Tapping while an answer is being read stops it and listens.
 */
/** After an answer, silent listens (each ends on the phone's own pause detection) before voice chat ends. */
export const QUIET_LISTENS = 2;
type Entry = { id: string; agent: AskableAgent; question: string; answer: string | null; note: string | null };
type Load = { kind: 'loading' } | { kind: 'failed'; state: Exclude<StaffFailureState, 'signed-out'> } | { kind: 'ready'; agents: MyAgents };

const ASK_NOTES: Record<Exclude<HonAskFailure, 'signed-out'>, string> = {
  'agent-off': 'Your owner has not turned this agent on for you. Nothing was sent.',
  paused: 'AI is paused or not included for this school right now. Nothing was sent.',
  full: 'This conversation is full. Starting a new one for your next question.',
  'no-staff-access': 'Not available for your role at this school.',
  changed: 'Something changed. Please ask again.',
  rejected: 'HON could not take that question. Remove phone numbers, emails or links and try again.',
  unknown: 'Not sure it went through. Tap Ask again to retry safely.',
  offline: 'You are offline. Tap Ask again when you are connected.',
};
const LOAD_NOTES: Record<Exclude<StaffFailureState, 'signed-out'>, string> = {
  'no-staff-access': 'HON is not available for your role at this school.',
  unavailable: 'HON is not available right now. Try again in a moment.',
  offline: 'You are offline.',
};

export function Hon({ api, school, newKey, onSignedOut }: { api: StaffApi; school: StaffSchool; newKey: () => string; onSignedOut: () => void }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [agent, setAgent] = useState<AskableAgent | 'kai'>('hon');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const conversation = useRef<string | null>(null);
  const conversationKey = useRef<string | null>(null);
  // The key for the question now in the box: reused while the same question to the same agent is retried.
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const makeVoice = useContext(StaffVoiceContext);
  const voice = useMemo(() => makeVoice?.({
    speechStatus: a => api.agentVoice(school, a),
    speak: (a, words, key) => api.agentSpeak(school, a, words, key),
  }) ?? null, [makeVoice, api, school]);
  const canTalk = useMemo(() => Boolean(voice?.canListen()), [voice]);
  /** Voice chat: null when off, else what it is doing now. */
  const [talk, setTalk] = useState<null | 'listening' | 'thinking' | 'speaking'>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const hearing = useRef<{ stop(): void; cancel(): void } | null>(null);
  const talking = useRef(false);
  const talks = useRef(0);
  /** Quiet listens in a row after an answer; the chat stays open through a short pause, like a call (owner 2026-12-04). */
  const quiet = useRef(0);
  /** True while a question is out; voice callbacks outlive a render, so `busy` alone is not enough. */
  const asking = useRef(false);
  const agentNow = useRef(agent);
  agentNow.current = agent;

  const read = useCallback(async () => {
    setLoad({ kind: 'loading' });
    const result = await api.myAgents(school);
    if (result.ok) {
      setLoad({ kind: 'ready', agents: result.data });
      const list = result.data.askable;
      const chips: (AskableAgent | 'kai')[] = [...list.slice(0, list[0] === 'hon' ? 1 : 0), ...(result.data.kai ? ['kai' as const] : []), ...list.filter(a => a !== 'hon')];
      setAgent(current => (chips.length && !chips.includes(current) ? chips[0]! : current));
    } else if (result.state === 'signed-out') onSignedOut();
    else setLoad({ kind: 'failed', state: result.state });
  }, [api, school, onSignedOut]);
  useEffect(() => { void read(); }, [read]);

  const endTalk = useCallback(() => {
    talking.current = false;
    hearing.current?.cancel(); hearing.current = null;
    voice?.stopSpeaking();
    setTalk(null);
  }, [voice]);
  // Nothing keeps listening or talking after the person switches agent or leaves the tab.
  useEffect(() => endTalk, [agent, endTalk]);
  // Or once the app leaves the screen (home button, lock, another app): voice chat never runs in the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') endTalk(); });
    return () => sub?.remove();
  }, [endTalk]);

  const hear = () => {
    if (!voice || !talking.current || hearing.current) return;
    setTalk('listening'); setText('');
    hearing.current = voice.listen({
      partial: heard => setText(heard.slice(0, QUESTION_MAX)),
      end: result => {
        hearing.current = null;
        if (!talking.current) return;
        if (result.kind === 'heard') { talks.current += 1; quiet.current = 0; void ask(result.text); return; }
        // A short pause after an answer keeps the chat going: listen again a couple of times before ending it.
        if (result.kind === 'nothing' && talks.current > 0 && quiet.current < QUIET_LISTENS) { quiet.current += 1; hear(); return; }
        // Going quiet just ends the chat; it is not a mistake to explain.
        endTalk(); setText('');
        if (result.kind !== 'nothing' || talks.current === 0) setVoiceNote(VOICE_NOTE[result.kind]);
      },
    }, VOICE_HINTS);
  };
  const say = (from: AskableAgent, words: string) => {
    if (!voice || !talking.current) return;
    setTalk('speaking');
    // Read to the end, or interrupted by a tap: either way the next question is listened for.
    voice.speak(from, spokenAnswer(words), () => {
      if (!talking.current) return;
      if (talks.current >= TALK_LIMIT) { endTalk(); setVoiceNote(TALK_PAUSED); return; }
      hear();
    });
  };
  const startTalk = () => {
    if (!voice || !canTalk || busy || agent === 'kai') return;
    talks.current = 0; quiet.current = 0; talking.current = true; setVoiceNote(null); setNote(null);
    hear();
  };
  const interrupt = () => {
    if (!talking.current) return;
    if (hearing.current) { hearing.current.stop(); return; }
    voice?.stopSpeaking();
  };

  const ask = async (spoken?: string) => {
    const question = (spoken ?? text).trim();
    const from = agentNow.current;
    if (!question || busy || asking.current || from === 'kai') return;
    asking.current = true;
    setBusy(true); setNote(null);
    if (spoken !== undefined) setTalk('thinking');
    const failed = (message: string) => { setNote(message); if (spoken !== undefined) endTalk(); };
    let toSay: string | null = null;
    try {
      if (!conversation.current) {
        conversationKey.current ??= newKey();
        const started = await api.startConversation(school, conversationKey.current);
        if (!started.ok) {
          if (started.state === 'signed-out') { onSignedOut(); return; }
          if (started.state !== 'unknown' && started.state !== 'offline') conversationKey.current = null;
          failed(ASK_NOTES[started.state]);
          return;
        }
        conversation.current = started.data.id;
      }
      const signature = `${conversation.current}|${from}|${question}`;
      if (pending.current?.signature !== signature) pending.current = { signature, key: newKey() };
      const result = await api.ask(school, conversation.current, from, question, pending.current.key, spoken !== undefined);
      if (!result.ok) {
        if (result.state === 'signed-out') { onSignedOut(); return; }
        if (result.state !== 'unknown' && result.state !== 'offline') pending.current = null;
        if (result.state === 'full') { conversation.current = null; conversationKey.current = null; }
        failed(ASK_NOTES[result.state]);
        if (spoken !== undefined) setText(question);
        if (result.state === 'agent-off') void read();
        return;
      }
      pending.current = null;
      const answer = result.data.status === 'COMPLETED' ? result.data.reply : null;
      const turn = turnNote(result.data);
      setEntries(list => [...list, { id: result.data.turnId, agent: from, question, answer, note: turn }]);
      setText('');
      if (spoken !== undefined) toSay = [answer, turn].filter(Boolean).join(' ') || 'No answer this time.';
    } finally {
      asking.current = false;
      setBusy(false);
    }
    // Read aloud only while voice chat is still on for the same agent; then the microphone opens for the next question.
    if (toSay !== null && talking.current && agentNow.current === from) say(from, toSay);
  };

  if (load.kind === 'loading') return <ActivityIndicator accessibilityLabel="Loading your AI team" color={T.ink} />;
  if (load.kind === 'failed') {
    return (
      <View style={[s.card, s.white]}>
        <Text style={s.muted}>{LOAD_NOTES[load.state]}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void read()} style={s.button}><Text style={s.buttonText}>Try again</Text></Pressable>
      </View>
    );
  }
  const { askable, webOnly, ready, kai } = load.agents;
  // HON first, then Kai, then the analysis agents.
  const chips: (AskableAgent | 'kai')[] = [...askable.filter(a => a === 'hon'), ...(kai ? ['kai' as const] : []), ...askable.filter(a => a !== 'hon')];
  if (!chips.length && !webOnly.length) {
    return (
      <View style={[s.card, s.white]}>
        <Text style={s.cardTitle}>No AI agents yet</Text>
        <Text style={s.muted}>Your owner has not turned on any AI agents for you at this school. They can do it in Staff, Roles and permissions.</Text>
      </View>
    );
  }
  return (
    <View style={s.stack}>
      <View style={[s.card, s.panel]}>
        <Text style={s.panelTitle}>Your AI team</Text>
        <View style={s.strip}>
          {chips.map(a => (
            <Pressable key={a} accessibilityRole="button" accessibilityLabel={`Ask ${AGENT_NAMES[a].name}, ${AGENT_NAMES[a].role}`} accessibilityState={{ selected: a === agent }}
              onPress={() => setAgent(a)} style={[s.chip, a === agent && s.chipOn]}>
              <Text style={[s.chipName, a === agent && s.chipNameOn]}>{AGENT_NAMES[a].name}</Text>
              <Text style={[s.chipRole, a === agent && s.chipRoleOn]}>{AGENT_NAMES[a].role}</Text>
            </Pressable>
          ))}
        </View>
        {webOnly.length ? <Text style={s.panelMuted}>{webOnly.map(a => AGENT_NAMES[a].name).join(', ')}: on the web for now.</Text> : null}
        {!ready ? <Text style={s.panelMuted}>The AI team is not available at this school right now.</Text> : null}
      </View>
      {agent === 'kai' ? <Kai api={api} school={school} newKey={newKey} onSignedOut={onSignedOut} /> : null}
      {agent !== 'kai' && entries.map(e => (
        <View key={e.id} style={s.gap}>
          <View style={s.mine}><Text style={s.mineText}>{e.question}</Text></View>
          <View style={[s.card, s.white]}>
            <Text style={s.from}>{AGENT_NAMES[e.agent].name}</Text>
            {e.answer ? <Text style={s.answer}>{e.answer}</Text> : null}
            {e.note ? <Text style={s.muted}>{e.note}</Text> : null}
          </View>
        </View>
      ))}
      {agent !== 'kai' && askable.length ? (
        <View style={[s.card, s.white]}>
          <TextInput accessibilityLabel={`Question for ${AGENT_NAMES[agent].name}`} placeholder={talk === 'listening' ? 'Listening…' : `Ask ${AGENT_NAMES[agent].name} about your school`} placeholderTextColor={T.muted}
            value={text} onChangeText={setText} multiline maxLength={QUESTION_MAX} style={s.input} editable={!talk} />
          {talk ? (
            <View style={s.talkBar}>
              <Pressable accessibilityRole="button" accessibilityLabel={talk === 'speaking' ? 'Stop reading and listen' : talk === 'listening' ? 'Done speaking' : 'Thinking'}
                disabled={talk === 'thinking'} onPress={interrupt} style={[s.talkState, talk === 'listening' && s.talkListening]}>
                <Text style={s.talkStateText}>{talk === 'listening' ? 'Listening… tap when done' : talk === 'thinking' ? `${AGENT_NAMES[agent].name} is thinking…` : `${AGENT_NAMES[agent].name} is speaking… tap to interrupt`}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="End voice chat" onPress={endTalk} style={s.endButton}><Text style={s.endText}>End</Text></Pressable>
            </View>
          ) : null}
          {!talk && !canTalk ? <Text style={s.hint}>Tip: tap the microphone on your keyboard to speak your question.</Text> : null}
          {note ? <Text style={s.alert}>{note}</Text> : null}
          {voiceNote ? <Text style={s.alert}>{voiceNote}</Text> : null}
          {!talk ? (
            <View style={s.row}>
              {canTalk ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`Talk with ${AGENT_NAMES[agent].name}`} disabled={busy || !ready} onPress={startTalk}
                  style={[s.button, s.talkButton, (busy || !ready) && s.disabled]}>
                  <Text style={s.talkButtonText}>Talk</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel="Ask" disabled={busy || !text.trim() || !ready} onPress={() => void ask()}
                style={[s.button, s.grow, (busy || !text.trim() || !ready) && s.disabled]}>
                {busy ? <ActivityIndicator accessibilityLabel="Asking" color={T.pillText} /> : <Text style={s.buttonText}>Ask</Text>}
              </Pressable>
            </View>
          ) : null}
          {canTalk && !talk ? <Text style={s.hint}>{VOICE_PRIVACY}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  stack: { gap: 16 },
  gap: { gap: 8 },
  card: { borderRadius: T.radius.card, padding: 20, gap: 12 },
  white: { backgroundColor: T.card, borderWidth: 1, borderColor: T.line },
  panel: { backgroundColor: T.panel },
  panelTitle: { color: T.panelText, fontSize: 18, fontWeight: '700' },
  panelMuted: { color: T.panelMuted, fontSize: 14, lineHeight: 20 },
  cardTitle: { color: T.ink, fontFamily: T.serif, fontSize: 24 },
  muted: { color: T.muted, fontSize: 15, lineHeight: 21 },
  alert: { color: T.alert, fontSize: 14, lineHeight: 20 },
  hint: { color: T.muted, fontSize: 13 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderRadius: 16, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  chipOn: { backgroundColor: T.orbit.cyan, borderColor: T.orbit.cyan },
  chipName: { color: T.panelText, fontSize: 15, fontWeight: '700' },
  chipNameOn: { color: T.ink },
  chipRole: { color: T.panelMuted, fontSize: 12 },
  chipRoleOn: { color: T.ink },
  mine: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: T.pill, borderRadius: 18, paddingVertical: 10, paddingHorizontal: 14 },
  mineText: { color: T.pillText, fontSize: 15, lineHeight: 21 },
  from: { color: T.muted, fontSize: 13, fontWeight: '600' },
  answer: { color: T.ink, fontSize: 16, lineHeight: 23 },
  input: { minHeight: 80, color: T.ink, fontSize: 16, lineHeight: 22, backgroundColor: T.soft, borderRadius: 16, padding: 14, textAlignVertical: 'top' },
  button: { backgroundColor: T.pill, borderRadius: T.radius.pill, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: T.pillText, fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  row: { flexDirection: 'row', gap: 10 },
  grow: { flex: 1 },
  talkButton: { flex: 1, backgroundColor: T.orbit.cyan },
  talkButtonText: { color: T.ink, fontSize: 16, fontWeight: '700' },
  talkBar: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
  talkState: { flex: 1, borderRadius: T.radius.pill, paddingVertical: 14, paddingHorizontal: 16, backgroundColor: T.soft, justifyContent: 'center' },
  talkListening: { backgroundColor: T.orbit.cyan },
  talkStateText: { color: T.ink, fontSize: 15, fontWeight: '600' },
  endButton: { borderRadius: T.radius.pill, paddingVertical: 14, paddingHorizontal: 20, backgroundColor: T.pill, justifyContent: 'center' },
  endText: { color: T.pillText, fontSize: 16, fontWeight: '700' },
});
