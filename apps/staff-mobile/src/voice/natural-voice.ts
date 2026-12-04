import type { AgentSpeechAgent } from '@hon/contracts/agent-speech';
import type { AgentSpeechApi, StaffVoice } from './voice';

/** Plays one WAV clip (base64). `onDone` runs once: true when it played to the end, false when stopped or it could not play. */
export type ClipPlayer = { play(base64Wav: string, onDone: (finished: boolean) => void): { stop(): void } };

/** Longer answers are read by the phone's own voice: a long clip takes too long to make to keep a conversation going. */
export const NATURAL_VOICE_MAX_CHARACTERS = 600;
/** How long the app waits for a clip before the phone's own voice reads the answer instead. */
export function naturalVoiceWaitMs(characters: number): number { return 3000 + 12 * Math.min(characters, NATURAL_VOICE_MAX_CHARACTERS); }
/** After HON says the agent's voice is not available, the phone's own voice is used without asking again for this long. */
const PHONE_FOR_MS = 5 * 60_000;
const BUSY_FOR_MS = 60_000;
const NATURAL_FOR_MS = 5 * 60_000;

/**
 * Each agent's own voice (0652, the Gemini voices the owner chose), with the phone's own voice behind it. If the school
 * does not have it, a limit was reached, the clip is slow or anything fails, the phone's voice reads the same words and
 * nothing else changes. A clip is only ever asked for once: a slow or lost request is dropped, never retried.
 */
export function createNaturalStaffVoice(options: { api: AgentSpeechApi | null; phone: StaffVoice; player: ClipPlayer; newKey: () => string; now?: () => number }): StaffVoice {
  const { phone, player, newKey } = options;
  const now = options.now ?? (() => Date.now());
  let turn = 0;
  let playing: { stop(): void } | null = null;
  let pending: ((finished: boolean) => void) | null = null;
  const phoneUntil = new Map<AgentSpeechAgent, number>();
  const naturalUntil = new Map<AgentSpeechAgent, number>();

  const interrupt = () => {
    turn += 1;
    const clip = playing; playing = null;
    try { clip?.stop(); } catch { /* already stopped */ }
    const told = pending; pending = null;
    told?.(false);
  };

  return {
    speak(agent, text, onDone) {
      interrupt();
      phone.stopSpeaking();
      const mine = turn;
      let handed = false;
      const usePhone = () => { if (handed || mine !== turn) return; handed = true; pending = null; phone.speak(agent, text, onDone); };
      const api = options.api;
      const words = text.trim();
      if (!api || !words || words.length > NATURAL_VOICE_MAX_CHARACTERS || now() < (phoneUntil.get(agent) ?? 0)) return usePhone();
      pending = onDone;
      const timer = setTimeout(usePhone, naturalVoiceWaitMs(words.length));
      void (async () => {
        try {
          if (now() >= (naturalUntil.get(agent) ?? 0)) {
            const status = await api.speechStatus(agent);
            if (mine !== turn || handed) return;
            if (!status.ok || status.data.voice !== 'NATURAL') {
              if (status.ok) phoneUntil.set(agent, now() + PHONE_FOR_MS);
              return usePhone();
            }
            naturalUntil.set(agent, now() + NATURAL_FOR_MS);
          }
          const clip = await api.speak(agent, words, newKey());
          if (mine !== turn || handed) return;
          if (!clip.ok) {
            naturalUntil.delete(agent);
            if (clip.state === 'busy') phoneUntil.set(agent, now() + BUSY_FOR_MS);
            else if (clip.state === 'off') phoneUntil.set(agent, now() + PHONE_FOR_MS);
            return usePhone();
          }
          handed = true;
          playing = player.play(clip.data.audio, finished => {
            if (mine !== turn) return;
            playing = null; pending = null;
            onDone(finished);
          });
        } catch { usePhone(); } finally { clearTimeout(timer); }
      })();
    },
    stopSpeaking() { interrupt(); phone.stopSpeaking(); },
    canListen: () => phone.canListen(),
    listen: (on, hints) => phone.listen(on, hints),
  };
}
