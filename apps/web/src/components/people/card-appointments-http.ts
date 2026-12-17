import { CRM_APPOINTMENT_STATUSES, type CrmAppointmentSummary, type CrmPersonAppointments, type CrmTrialOutcomeStatus } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Appointments on the contact card (David, 2026-12-15: "appointments should also be able to edit or add from here").
 * Reads one person's appointments (GET crm/people/:id/trials) and sends the existing trial commands: book (POST
 * crm/leads/:lead/trials), move (POST crm/appointments/:id/reschedule) and close (POST crm/appointments/:id/outcome).
 * The server checks permission, the school, the plan and every rule; nothing here messages anyone.
 */
export type CardAppointmentsScope = Readonly<{ organizationId: string; schoolId: string }>;
export type CardAppointmentErrorKind = 'SESSION' | 'DENIED' | 'GONE' | 'STALE' | 'ACTIVE' | 'IN_CLASS' | 'INVALID' | 'REJECTED' | 'UNKNOWN';
export class CardAppointmentError extends Error {
  constructor(readonly kind: CardAppointmentErrorKind) { super(`CARD_APPOINTMENT_${kind}`); }
}
export type TrialTimes = Readonly<{ startsAt: string; endsAt: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = ['TRIAL', 'CONSULTATION'];
const bad = (): never => { throw new CardAppointmentError('UNKNOWN'); };
const id = (value: unknown): string => { if (typeof value !== 'string' || !UUID.test(value)) throw new CardAppointmentError('REJECTED'); return value.toLowerCase(); };
const base = (s: CardAppointmentsScope) => `/api/v1/organizations/${id(s.organizationId)}/schools/${id(s.schoolId)}/crm`;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const instant = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const KEYS = ['id', 'crmLeadId', 'appointmentType', 'status', 'startsAt', 'endsAt', 'createdByPrincipalId', 'version', 'createdAt', 'updatedAt'];
const OPTIONAL = ['location', 'notes'];

/** One appointment exactly as the contract states it; anything else is an unverified answer. */
export function verifyAppointment(v: unknown): CrmAppointmentSummary {
  if (!isObject(v) || KEYS.some(k => !Object.hasOwn(v, k)) || Object.keys(v).some(k => !KEYS.includes(k) && !OPTIONAL.includes(k))) return bad();
  if (typeof v.id !== 'string' || !UUID.test(v.id) || typeof v.crmLeadId !== 'string' || !UUID.test(v.crmLeadId) || typeof v.createdByPrincipalId !== 'string'
    || !UUID.test(v.createdByPrincipalId) || !TYPES.includes(v.appointmentType as string) || !(CRM_APPOINTMENT_STATUSES as readonly unknown[]).includes(v.status)
    || !instant(v.startsAt) || !instant(v.endsAt) || !instant(v.createdAt) || !instant(v.updatedAt) || !Number.isSafeInteger(v.version) || (v.version as number) < 1
    || Date.parse(v.endsAt as string) <= Date.parse(v.startsAt as string)) return bad();
  for (const k of OPTIONAL) if (v[k] !== undefined && (typeof v[k] !== 'string' || !(v[k] as string).trim() || (v[k] as string).length > 2000)) return bad();
  return v as unknown as CrmAppointmentSummary;
}

export function verifyPersonAppointments(v: unknown): CrmPersonAppointments {
  if (!isObject(v) || Object.keys(v).sort().join() !== 'appointments,bookingLeadId,inClassAppointmentIds' || !Array.isArray(v.appointments) || v.appointments.length > 50) return bad();
  if (v.bookingLeadId !== null && (typeof v.bookingLeadId !== 'string' || !UUID.test(v.bookingLeadId))) return bad();
  const appointments = v.appointments.map(verifyAppointment), listed = new Set(appointments.map(a => a.id.toLowerCase()));
  // Only trials of this list can be named as booked into a class.
  if (!Array.isArray(v.inClassAppointmentIds) || v.inClassAppointmentIds.some(x => typeof x !== 'string' || !listed.has(x.toLowerCase()))) return bad();
  return { bookingLeadId: v.bookingLeadId as string | null, appointments, inClassAppointmentIds: v.inClassAppointmentIds as string[] };
}

function kindOf(status: number, code: unknown): CardAppointmentErrorKind {
  if (status === 401) return 'SESSION';
  if (status === 403) return 'DENIED';
  if (status === 404) return 'GONE';
  if (status === 400) return 'INVALID';
  if (status === 409) {
    if (code === 'TRIAL_ALREADY_SCHEDULED') return 'ACTIVE';
    if (code === 'CRM_TRIAL_BOOKED_IN_CLASS') return 'IN_CLASS';
    if (code === 'VERSION_CONFLICT' || code === 'CRM_APPOINTMENT_NOT_SCHEDULED' || code === 'CRM_APPOINTMENT_NOT_TRIAL') return 'STALE';
    if (code === 'IDEMPOTENCY_KEY_REUSED') return 'REJECTED';
    return 'UNKNOWN';
  }
  return 'UNKNOWN';
}

async function send(path: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try { response = await fetch(path, { ...init, mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }); }
  catch (error) { if ((error as { name?: string })?.name === 'AbortError') throw error; throw new CardAppointmentError('UNKNOWN'); }
  if (!response.ok) {
    if (response.status === 401) reportConfirmedSessionInvalidation();
    let code: unknown;
    try { const body: unknown = await response.json(); code = isObject(body) ? body.code : undefined; } catch { code = undefined; }
    throw new CardAppointmentError(kindOf(response.status, code));
  }
  let body: unknown;
  try { body = await response.json(); } catch { return bad(); }
  if (!isObject(body) || !Object.hasOwn(body, 'data')) return bad();
  return body.data;
}

const command = (path: string, body: object, key: string) => {
  if (!UUID.test(key)) throw new CardAppointmentError('REJECTED');
  return send(path, { method: 'POST', body: JSON.stringify(body),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': key, 'X-HON-Human-Command': 'crm-trial-appointment' } });
};
const times = (t: TrialTimes) => {
  if (!instant(t.startsAt) || !instant(t.endsAt) || Date.parse(t.endsAt) <= Date.parse(t.startsAt)) throw new CardAppointmentError('INVALID');
  return { startsAt: new Date(t.startsAt).toISOString(), endsAt: new Date(t.endsAt).toISOString() };
};

export const cardAppointmentsApi = {
  async read(scope: CardAppointmentsScope, personId: string, signal?: AbortSignal): Promise<CrmPersonAppointments> {
    const data = await send(`${base(scope)}/people/${id(personId)}/trials`, { method: 'GET', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    return verifyPersonAppointments(data);
  },
  /** Books a trial on the lead the read named. */
  async book(scope: CardAppointmentsScope, leadId: string, at: TrialTimes, location: string, key: string): Promise<CrmAppointmentSummary> {
    const place = location.trim().slice(0, 160);
    const sent = times(at);
    const saved = verifyAppointment(await command(`${base(scope)}/leads/${id(leadId)}/trials`, { ...sent, ...(place ? { location: place } : {}) }, key));
    if (saved.crmLeadId.toLowerCase() !== leadId.toLowerCase() || saved.status !== 'SCHEDULED' || Date.parse(saved.startsAt) !== Date.parse(sent.startsAt)) return bad();
    return saved;
  },
  /** Moves a scheduled trial to new times; the version must be the one the card showed. */
  async move(scope: CardAppointmentsScope, appointment: CrmAppointmentSummary, at: TrialTimes, key: string): Promise<CrmAppointmentSummary> {
    const sent = times(at);
    const saved = verifyAppointment(await command(`${base(scope)}/appointments/${id(appointment.id)}/reschedule`, { ...sent, expectedVersion: appointment.version }, key));
    if (saved.id.toLowerCase() !== appointment.id.toLowerCase() || saved.version !== appointment.version + 1 || Date.parse(saved.startsAt) !== Date.parse(sent.startsAt)) return bad();
    return saved;
  },
  /** Came, did not come, or cancelled: the existing trial outcome command. */
  async close(scope: CardAppointmentsScope, appointment: CrmAppointmentSummary, status: CrmTrialOutcomeStatus, key: string): Promise<CrmAppointmentSummary> {
    const saved = verifyAppointment(await command(`${base(scope)}/appointments/${id(appointment.id)}/outcome`, { status, expectedVersion: appointment.version }, key));
    if (saved.id.toLowerCase() !== appointment.id.toLowerCase() || saved.status !== status || saved.version !== appointment.version + 1) return bad();
    return saved;
  },
};
export type CardAppointmentsApi = typeof cardAppointmentsApi;
