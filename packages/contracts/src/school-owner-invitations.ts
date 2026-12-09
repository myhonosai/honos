/** P0-1 account binding; never commercial access or a client-selected role. */
export const OWNER_INVITATION_CONFIRMATION = 'ACCEPT_SCHOOL_OWNER_INVITATION' as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function accountUuid(v: unknown): string { if (typeof v !== 'string' || !uuid.test(v)) throw new Error('ACCOUNT_INPUT_INVALID'); return v; }
export function accountClosed(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v,k))) throw new Error('ACCOUNT_INPUT_INVALID');
  return v as Record<string,unknown>;
}
function token(v: unknown): string { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(v)) throw new Error('ACCOUNT_INPUT_INVALID'); return v; }
export interface OwnerInvitationInput { schoolId: string; email: string; ttlHours: number; token: string; scope?: 'GROUP' }
/** 0745: optional scope GROUP makes the owner of every location in the school's organization (and locations added later). */
export function validateOwnerInvitationInput(v: unknown): OwnerInvitationInput {
  const group = !!v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v,'scope');
  const o = accountClosed(v,group?['schoolId','email','ttlHours','token','scope']:['schoolId','email','ttlHours','token']);
  if (group && o.scope !== 'GROUP') throw new Error('ACCOUNT_INPUT_INVALID');
  if (typeof o.email !== 'string' || o.email !== o.email.toLowerCase().trim() || o.email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)
    || !Number.isInteger(o.ttlHours) || (o.ttlHours as number)<1 || (o.ttlHours as number)>168) throw new Error('ACCOUNT_INPUT_INVALID');
  const base={schoolId:accountUuid(o.schoolId),email:o.email,ttlHours:o.ttlHours as number,token:token(o.token)};
  return Object.freeze(group?{...base,scope:'GROUP' as const}:base);
}
export function validateOwnerInvitationAcceptance(v: unknown) {
  const o=accountClosed(v,['invitationId','token','confirmation']);
  if(o.confirmation!==OWNER_INVITATION_CONFIRMATION) throw new Error('ACCOUNT_INPUT_INVALID');
  return Object.freeze({invitationId:accountUuid(o.invitationId),token:token(o.token),confirmation:OWNER_INVITATION_CONFIRMATION});
}
export interface OwnerInvitation { invitationId: string; organizationId: string; schoolId: string; email: string; expiresAt: string; status: 'PENDING'|'ACCEPTED'|'EXPIRED'|'REVOKED' }
export function validateOwnerInvitation(v: unknown): OwnerInvitation {
  const o=accountClosed(v,['invitationId','organizationId','schoolId','email','expiresAt','status']);
  if(typeof o.email!=='string' || o.email.length>254 || typeof o.expiresAt!=='string' || !Number.isFinite(Date.parse(o.expiresAt))
    || !['PENDING','ACCEPTED','EXPIRED','REVOKED'].includes(String(o.status))) throw new Error('ACCOUNT_RESPONSE_INVALID');
  return {invitationId:accountUuid(o.invitationId),organizationId:accountUuid(o.organizationId),schoolId:accountUuid(o.schoolId),email:o.email,expiresAt:o.expiresAt,status:o.status as OwnerInvitation['status']};
}
export interface OwnerAccountReceipt { invitationId: string; organizationId: string; schoolId: string; accountStatus: 'OWNER_BOUND'; accessGranted: false; billingActivated: false; aiCreditsGranted: false }
export function validateOwnerAccountReceipt(v: unknown): OwnerAccountReceipt {
  const o=accountClosed(v,['invitationId','organizationId','schoolId','accountStatus','accessGranted','billingActivated','aiCreditsGranted']);
  if(o.accountStatus!=='OWNER_BOUND'||o.accessGranted!==false||o.billingActivated!==false||o.aiCreditsGranted!==false) throw new Error('ACCOUNT_RESPONSE_INVALID');
  return {invitationId:accountUuid(o.invitationId),organizationId:accountUuid(o.organizationId),schoolId:accountUuid(o.schoolId),accountStatus:'OWNER_BOUND',accessGranted:false,billingActivated:false,aiCreditsGranted:false};
}

/**
 * HQ "Email the invitation": HON emails one pending owner invitation's link to the address the invitation was recorded for.
 * The address comes from the database, never from this input. The link alone gives nobody access: accepting still needs a
 * HON-verified sign-in with the invited email and the matching token.
 */
export interface OwnerInvitationEmailInput { schoolId: string; invitationId: string; token: string }
export function validateOwnerInvitationEmailInput(v: unknown): OwnerInvitationEmailInput {
  const o = accountClosed(v, ['schoolId', 'invitationId', 'token']);
  return Object.freeze({ schoolId: accountUuid(o.schoolId), invitationId: accountUuid(o.invitationId), token: token(o.token) });
}
export const OWNER_INVITATION_EMAIL_DELIVERIES = ['SENT', 'NOT_SENT', 'UNKNOWN'] as const;
export type OwnerInvitationEmailDelivery = typeof OWNER_INVITATION_EMAIL_DELIVERIES[number];
export interface OwnerInvitationEmailReceipt { invitationId: string; email: string; delivery: OwnerInvitationEmailDelivery }
export function validateOwnerInvitationEmailReceipt(v: unknown): OwnerInvitationEmailReceipt {
  const o = accountClosed(v, ['invitationId', 'email', 'delivery']);
  if (typeof o.email !== 'string' || o.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)
    || typeof o.delivery !== 'string' || !(OWNER_INVITATION_EMAIL_DELIVERIES as readonly string[]).includes(o.delivery)) throw new Error('ACCOUNT_RESPONSE_INVALID');
  return Object.freeze({ invitationId: accountUuid(o.invitationId), email: o.email, delivery: o.delivery as OwnerInvitationEmailDelivery });
}
/** The public page the emailed button opens. The ID and token ride in the fragment, which browsers never send to a server. */
export const OWNER_INVITE_LINK_PATH = '/owner-invite' as const;
export function ownerInviteLink(origin: string, invitationId: string, inviteToken: string): string {
  return `${origin}${OWNER_INVITE_LINK_PATH}#i=${accountUuid(invitationId)}&c=${token(inviteToken)}`;
}
