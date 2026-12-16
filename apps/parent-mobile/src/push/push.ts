import type { ParentPushPlatform } from '@hon/contracts/parent-push';
import type { ParentApi } from '../api/client';

/**
 * Which alert was tapped: an announcement opens Home, a school message reply (0658) opens Messages, an automatic school
 * alert (0800) opens Home, or Schedule for a class reminder.
 */
export type OpenedAlert = 'announcement' | 'message' | 'schedule';

/** What the phone can do for school notifications. The Expo version lives in expo-push.ts; tests pass a fake. */
export interface PhonePush {
  platform: ParentPushPlatform;
  /** The phone's Expo push token, asking permission first when `ask` is true. Null when not allowed or not available. */
  token(ask: boolean): Promise<string | null>;
  /** Calls back when the person taps a school notification, with which kind it was. Returns the unsubscribe. */
  onOpenAlert(listener: (alert: OpenedAlert) => void): () => void;
}

export type PushRegistration = 'registered' | 'not-sending' | 'not-allowed' | 'not-saved';

/**
 * Signs this phone up for the signed-in family member. Asks for permission only when the school's server actually sends
 * notifications, so nobody is asked for something that would never arrive. Nothing is registered for the sample family.
 */
export async function registerPhone(api: ParentApi, phone: PhonePush, newKey: () => string): Promise<PushRegistration> {
  try {
    const status = await api.pushStatus();
    if (!status.ok || !status.data.sending) return 'not-sending';
  } catch { return 'not-sending'; }
  let token: string | null;
  try { token = await phone.token(true); } catch { token = null; }
  if (!token) return 'not-allowed';
  try {
    const saved = await api.registerPushDevice(token, phone.platform, newKey());
    return saved.ok ? 'registered' : 'not-saved';
  } catch { return 'not-saved'; }
}

/** Best effort on sign out: tell the school's server to stop, but never hold sign out up for more than a few seconds. */
export async function unregisterPhone(api: ParentApi, phone: PhonePush, newKey: () => string, waitMs = 3000): Promise<void> {
  const attempt = (async () => {
    const token = await phone.token(false);
    if (token) await api.unregisterPushDevice(token, newKey());
  })().catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([attempt, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
}
