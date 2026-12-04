import { createContext } from 'react';
import type { AgentSpeechAgent } from '@hon/contracts/agent-speech';
import type { AgentSpeech, AgentVoiceStatus, StaffRead } from '../api/client';

export type HeardResult = { kind: 'heard'; text: string } | { kind: 'nothing' | 'denied' | 'unavailable' };

/**
 * Voice for the HON tab, supplied by the phone (expo-voice.ts, natural-voice.ts) so the screen and its tests never touch
 * native modules. Listening uses the phone's own speech service, one question at a time, only while voice chat is on.
 * Speaking uses the agent's own voice made by HON's speech service when the school has it, else the phone's voice.
 */
export type StaffVoice = {
  /** Reads text aloud in this agent's voice, replacing anything being read. `onDone` runs once: true when read to the end. */
  speak(agent: AgentSpeechAgent, text: string, onDone: (finished: boolean) => void): void;
  stopSpeaking(): void;
  /** False when this phone has no speech service, so voice chat is not offered. */
  canListen(): boolean;
  /** Hears one question. `stop` ends it and delivers what was heard; `cancel` ends it and delivers nothing. */
  listen(on: { partial(text: string): void; end(result: HeardResult): void }, hints?: readonly string[]): { stop(): void; cancel(): void };
};

/** The two speech calls, bound to the school on screen (the server re-decides the agent's switch on each one). */
export type AgentSpeechApi = {
  speechStatus(agent: AgentSpeechAgent): Promise<StaffRead<AgentVoiceStatus>>;
  speak(agent: AgentSpeechAgent, text: string, idempotencyKey: string): Promise<AgentSpeech>;
};
/** Supplied by the app: makes the voice for one school. Null on a platform without voice. */
export type StaffVoiceFactory = (speech: AgentSpeechApi) => StaffVoice;
export const StaffVoiceContext = createContext<StaffVoiceFactory | null>(null);

/** What an agent says for an answer: plain sentences, without list marks, emphasis or links. */
export function spokenAnswer(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+/gi, '')
    .replace(/[*_`#>|]+/g, ' ')
    .split(/\n+/)
    .map(line => line.replace(/^\s*(?:[-•]|\d+[.)])\s+/, '').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .map(line => (/[.!?:…]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .slice(0, 1500);
}

/** After this many spoken questions in a row voice chat pauses and waits for a tap, so it never runs on unattended. */
export const TALK_LIMIT = 20;

const SCHOOL_WORDS = ['HON', 'Claire', 'Alex', 'Jordan', 'Lena', 'Kai', 'attendance', 'belt test', 'membership', 'tuition', 'trial class', 'leads', 'renewals',
  'revenue', 'schedule', 'curriculum', 'sparring', 'pro shop'];
/** Words the phone's recognizer should expect. Stays on the phone's speech service. */
export const VOICE_HINTS: readonly string[] = SCHOOL_WORDS;

export const VOICE_NOTE: Record<Exclude<HeardResult['kind'], 'heard'>, string> = {
  nothing: "I didn't catch that. Tap Talk to try again, or type your question.",
  denied: "The microphone is off for HON Staff. You can turn it on in your phone's settings, or type your question.",
  unavailable: "Voice isn't available on this phone right now. You can type your question.",
};
export const TALK_PAUSED = 'Voice chat paused. Tap Talk to keep going.';
export const VOICE_PRIVACY = "Voice chat listens only while it is on, and stops when you go quiet, tap End or leave the tab. Your phone's speech service (Apple or Google) turns what you say into text; HON gets only the text. Answers are read by the agent's own voice when your school has it on (the answer's words are sent to a speech service), otherwise by your phone's voice.";
