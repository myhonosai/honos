import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  saasUuid, validateCreativeAssetView, validateHqCreativeAssetDeletion, validateHqCreativeAssetDeletionRecord, validateHqCreativeAssetReadGrant,
  validateHqCreativeAssetRemovalConfirmation, validateHqCreativeAssetReview, validateHqCreativeAssetReviewInput,
  type CreativeAssetView, type HqCreativeAssetDeletion, type HqCreativeAssetReviewResult,
} from '@hon/contracts';
import { emitTelemetry } from '../observability/telemetry.js';
import { SaasBillingService } from '../saas-billing/saas-billing.service.js';
import { CREATIVE_MEDIA_LIMITS, CREATIVE_MEDIA_STORE, type CreativeMediaStore } from '../creative-studio/media/creative-media-store.js';

function parse<T>(work: () => T): T {
  try { return work(); } catch { throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); }
}

/**
 * 0718 HQ stored provider results. The database decides who may (hq.marketing.read to view; hq.marketing.manage to delete
 * or review) and which object; the storage key never leaves the server. A view is a 5-minute signed URL; a delete stops
 * reads at once, then removes the file (a failed removal is retried by repeating the delete).
 */
@Injectable()
export class HqCreativeMediaService {
  constructor(private readonly billing: SaasBillingService, @Inject(CREATIVE_MEDIA_STORE) private readonly store: CreativeMediaStore) {}

  async view(subject: string, assetId: unknown): Promise<CreativeAssetView> {
    const asset = parse(() => saasUuid(assetId));
    if (this.store.readiness() !== 'READY') throw new ServiceUnavailableException({ code: 'CREATIVE_STORAGE_NOT_CONNECTED' });
    const grant = await this.billing.call('authorizeHqCreativeAssetRead', [subject, asset], validateHqCreativeAssetReadGrant);
    if (grant.assetId !== asset) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    const seconds = CREATIVE_MEDIA_LIMITS.signedReadSeconds;
    const expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
    let url: string;
    try { url = await this.store.signedReadUrl(grant.storageKey, seconds); }
    catch { throw new ServiceUnavailableException({ code: 'CREATIVE_STORAGE_UNAVAILABLE' }); }
    try { return validateCreativeAssetView({ assetId: asset, mediaType: grant.mediaType, url, expiresAt }); }
    catch { throw new ServiceUnavailableException({ code: 'CREATIVE_STORAGE_UNAVAILABLE' }); }
  }

  async remove(subject: string, assetId: unknown, body: unknown): Promise<HqCreativeAssetDeletion> {
    const asset = parse(() => saasUuid(assetId));
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    const record = await this.billing.call('deleteHqCreativeAsset', [subject, asset], validateHqCreativeAssetDeletionRecord);
    if (record.assetId !== asset) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    let fileRemoved = record.fileRemoved;
    if (!fileRemoved && this.store.readiness() === 'READY') {
      try {
        await this.store.remove(record.storageKey);
        fileRemoved = (await this.billing.call('confirmHqCreativeAssetRemoved', [subject, asset], validateHqCreativeAssetRemovalConfirmation)).fileRemoved;
      } catch {
        emitTelemetry('warn', 'hq_creative.asset_file_removal_pending', { component: 'hq-creative' });
      }
    }
    return validateHqCreativeAssetDeletion({ assetId: asset, fileRemoved });
  }

  /** An HQ marketing manager approves or rejects one provider result (human command; self-approval allowed). */
  async review(subject: string, assetId: unknown, body: unknown): Promise<HqCreativeAssetReviewResult> {
    const [asset, input] = parse(() => [saasUuid(assetId), validateHqCreativeAssetReviewInput(body)] as const);
    const result = await this.billing.call('reviewHqCreativeAsset', [subject, asset, input.decision], validateHqCreativeAssetReview);
    if (result.assetId !== asset || result.review !== input.decision) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    return result;
  }
}
