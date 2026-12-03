import type { CreativeAvatar, CreativeAvatarVideo, CreativePhotoConsent, CreativeGeneration, CreativeStudioProviderState, SaasCreativeSchoolWallet } from '@hon/contracts';

/**
 * What Creative Studio shows from the school's own creative wallet read. School views carry no provider
 * cost or provider identity, and this projection keeps only what a school person needs.
 */
export type StudioRate = Readonly<{ operationCode: string; mediaKind: 'IMAGE' | 'VIDEO'; displayName: string; billingUnit: 'IMAGE' | 'VIDEO_SECOND' | 'REQUEST';
  creditsPerUnit: number; maxUnitsPerRequest: number; provisional: boolean }>;
export type StudioEntry = Readonly<{ entryId: string; entryKind: string; lotKind: string; credits: number; occurredAt: string }>;
export type StudioPackage = Readonly<{ packageCode: string; totalCredits: number; bonusCredits: number; priceMinor: number; currency: 'usd' }>;
export type StudioWallet = Readonly<{
  programActive: boolean; eligible: boolean; reason: string | null; window: Readonly<{ startsAt: string; endsAt: string }> | null;
  available: number; held: number; monthlyIncluded: number; rates: readonly StudioRate[] | null;
  /** HON's own school (0726): spends from its HON_OWN lot, so there is no credit limit to show. */
  unlimited: boolean;
  history: readonly StudioEntry[]; packages: readonly StudioPackage[];
}>;
export type StudioState =
  | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; wallet: StudioWallet }>;

/** Most recent first, at most this many ledger lines. */
export const STUDIO_HISTORY_LIMIT = 12;

type WalletRate = NonNullable<SaasCreativeSchoolWallet['rates']>['rates'][number];
/** Website rates (0690) pay for AI website edits only; the image and video studio never offers them. */
const isMediaRate = (rate: WalletRate): rate is WalletRate & { mediaKind: 'IMAGE' | 'VIDEO' } => rate.mediaKind !== 'WEBSITE';

export function studioWallet(data: SaasCreativeSchoolWallet): StudioWallet {
  return {
    programActive: data.program.status === 'ACTIVE', eligible: data.eligibility.eligible, reason: data.eligibility.reason,
    window: data.eligibility.window && { startsAt: data.eligibility.window.startsAt, endsAt: data.eligibility.window.endsAt },
    available: data.balance.availableCredits, held: data.balance.heldCredits, monthlyIncluded: data.program.monthlyIncludedCredits,
    unlimited: data.balance.byKind.some(k => k.kind === 'HON_OWN' && k.availableCredits > 0),
    rates: data.rates && data.rates.rates.filter(isMediaRate).map(rate => ({ operationCode: rate.operationCode, mediaKind: rate.mediaKind, displayName: rate.displayName,
      billingUnit: rate.billingUnit, creditsPerUnit: rate.creditsPerUnit, maxUnitsPerRequest: rate.maxUnitsPerRequest, provisional: rate.rateBasis === 'PROVISIONAL' })),
    history: [...data.history].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, STUDIO_HISTORY_LIMIT)
      .map(entry => ({ entryId: entry.entryId, entryKind: entry.entryKind, lotKind: entry.lotKind, credits: entry.credits, occurredAt: entry.occurredAt })),
    packages: data.packages.map(pack => ({ packageCode: pack.packageCode, totalCredits: pack.totalCredits, bonusCredits: pack.bonusCredits, priceMinor: pack.priceMinor, currency: pack.currency })),
  };
}

export type GenerationsState =
  | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; provider: CreativeStudioProviderState; items: readonly CreativeGeneration[] }>;
/** What the last create attempt from this tab is known to have done. Nothing here is a balance or a charge. */
export type CreateOutcome =
  | null | Readonly<{ kind: 'SENDING' }> | Readonly<{ kind: 'UNKNOWN' }> | Readonly<{ kind: 'HIDDEN_PENDING' }>
  | Readonly<{ kind: 'DONE' | 'HELD' | 'FAILED' | 'NOT_CONNECTED' | 'INVALID' | 'PROMPT_REFUSED' }> | Readonly<{ kind: 'REFUSED'; code: string | null }>
  /** Check again (or a first attempt refused by access) could not settle an earlier request; it stays unconfirmed and kept. */
  | Readonly<{ kind: 'RETRY_BLOCKED'; cause: 'DENIED' | 'NOT_CONNECTED' | 'REFUSED' | 'INVALID'; code: string | null }>;
/** Whether this tab holds a create whose outcome is not known. Survives concealment; never shows the request itself. */
export type CreateLock = 'NONE' | 'SENDING' | 'UNRESOLVED';

/** A1 (0276): the school's avatars, each made by one avatar.create generation. */
export type AvatarsState =
  | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; provider: CreativeStudioProviderState; items: readonly CreativeAvatar[] }>;
/** A2 (0277): the school's avatar videos, each made by one avatar.video generation. */
export type VideosState =
  | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; items: readonly CreativeAvatarVideo[] }>;
/** A3 (0684): the signed-in person's own consented photos; a live school owner also sees every staff consent (never the image). */
export type PhotosState =
  | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'DENIED' }> | Readonly<{ state: 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; items: readonly CreativePhotoConsent[]; canManageAll: boolean }>;
/** What this tab's last photo save or delete is known to have done. Deleting is safe to repeat; a save keeps its key until known. */
export type PhotoOutcome =
  | null | Readonly<{ kind: 'SAVING' | 'SAVED' | 'SAVE_UNKNOWN' | 'SAVE_INVALID' | 'DELETING' | 'DELETED' | 'DELETE_UNKNOWN' | 'DENIED' }>;
