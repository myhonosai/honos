import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import {
  CREATIVE_AVATAR_OPERATION, CREATIVE_AVATAR_VIDEO_OPERATION, CREATIVE_GENERATION_LIMITS, checkCreativePrompt, validateHqCreativeAssetReadGrant,
  validateHqCreativeAvatar, validateHqCreativeAvatarInput, validateHqCreativeAvatarList, validateHqCreativeAvatarReceipt, validateHqCreativeAvatarRecords,
  validateHqCreativeAvatarVideoInput, validateHqCreativeAvatarVideoReceipt, hqCreativeAvatarStatus,
  type HqCreativeAvatar, type HqCreativeAvatarList, type HqCreativeAvatarReceipt, type HqCreativeAvatarVideoReceipt, CREATIVE_PROVIDER_JOB_ID, saasUuid, validateCreativeProviderJobReceipt, validateHqCreativeBudgetInput, validateHqCreativeBudgetReceipt,
  validateHqCreativeGeneration, validateHqCreativeGenerationInput, validateHqCreativeGenerationReceipt, validateHqCreativeResolveInput,
  validateHqCreativeStudio, validateHqCreativeStudioRecords,
  type HqCreativeGeneration, type HqCreativeGenerationReceipt, type HqCreativeStudio,
  HQ_CREATIVE_TWIN_LIMITS, HQ_CREATIVE_TWIN_MEDIA_KINDS, isHqCreativeTwinWav, validateHqCreativeTwinDeleted, validateHqCreativeTwinInput,
  validateHqCreativeTwinMedia, validateHqCreativeTwinReceipt, validateHqCreativeTwinRecords,
  type HqCreativeTwinDeleted, type HqCreativeTwinMedia, type HqCreativeTwinReceipt, type HqCreativeTwinRecords,
} from '@hon/contracts';
import { SaasBillingService } from '../saas-billing/saas-billing.service.js';
import { CREATIVE_PROVIDER_RUNTIME, isAsyncCreativeProviderRuntime, type AsyncCreativeProviderRuntime, type CreativeAvatarLook, type CreativeInvocation, type CreativeProviderRoute, type CreativeProviderRuntime } from '../creative-studio/creative-provider-runtime.js';
import { CREATIVE_MEDIA_LIMITS, CREATIVE_MEDIA_STORE, type CreativeMediaStore } from '../creative-studio/media/creative-media-store.js';
import { notSentOutcome, thrownOutcome, unknownOutcome, verifiedOutcome, type CreativeOutcome } from '../creative-studio/creative-outcome.js';
import { emitTelemetry } from '../observability/telemetry.js';
import { PhotoMetadataError, stripPhotoMetadata } from '../creative-studio/photo-metadata.js';

function parse<T>(work: () => T): T {
  try { return work(); } catch { throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); }
}
/** The free prompt check (as schools, C4), before anything is reserved. */
function allowedPrompt(text: string, realisticStyle = false): void {
  if (!checkCreativePrompt(text, { realisticStyle }).allowed) throw new BadRequestException({ code: 'CREATIVE_PROMPT_NOT_ALLOWED' });
}

/**
 * What the database records for a provider outcome (0253 record_hq_creative_generation_result, same shape as 0216). The
 * school studio's verification is reused, so the cost basis (0637) travels with every cost and 0651 stores it.
 */
type Outcome = CreativeOutcome;
const unknown = unknownOutcome;

/**
 * M2 HQ Creative Studio. HQ authority, the HQ credit cap, the platform creative pause, idempotency and immutability live in
 * the database (0253); this service validates closed inputs and outputs, makes the one provider call through the injected
 * runtime (unconfigured in production: 503 before any write) and records its outcome exactly once. It never retries a
 * provider call and never touches a school creative wallet.
 */
@Injectable()
export class HqCreativeService {
  constructor(
    private readonly billing: SaasBillingService,
    @Inject(CREATIVE_PROVIDER_RUNTIME) private readonly provider: CreativeProviderRuntime,
    @Optional() @Inject(CREATIVE_MEDIA_STORE) private readonly media?: CreativeMediaStore,
  ) {}

  private connected(): boolean { return this.provider.readiness() === 'READY'; }

  async studio(subject: string): Promise<HqCreativeStudio> {
    const records = await this.billing.call('readHqCreativeStudio', [subject], validateHqCreativeStudioRecords);
    try { return validateHqCreativeStudio({ provider: this.connected() ? 'CONNECTED' : 'NOT_CONNECTED', ...records }); }
    catch { throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' }); }
  }

  async read(subject: string, id: unknown): Promise<HqCreativeGeneration> {
    const generationId = parse(() => saasUuid(id));
    return this.billing.call('readHqCreativeGeneration', [subject, generationId], (v) => {
      const g = validateHqCreativeGeneration(v); if (g.generationId.toLowerCase() !== generationId.toLowerCase()) throw new Error('mismatch'); return g;
    });
  }

  async setBudget(subject: string, body: unknown, key: unknown) {
    const [input, k] = parse(() => [validateHqCreativeBudgetInput(body), saasUuid(key)] as const);
    return this.billing.call('setHqCreativeBudget', [subject, JSON.stringify(input), k], (v) => {
      const r = validateHqCreativeBudgetReceipt(v); if (r.budget.periodStart !== input.periodStart) throw new Error('mismatch'); return r;
    });
  }

  async resolve(subject: string, id: unknown, body: unknown, key: unknown) {
    const [generationId, input, k] = parse(() => [saasUuid(id), validateHqCreativeResolveInput(body), saasUuid(key)] as const);
    return this.billing.call('resolveHqCreativeGeneration', [subject, generationId, JSON.stringify(input), k], (v) => {
      const r = validateHqCreativeGenerationReceipt(v);
      if (r.generation.generationId.toLowerCase() !== generationId.toLowerCase()
        || r.generation.status !== (input.resolution === 'SUCCEEDED' ? 'RESOLVED_CHARGED' : 'RESOLVED_NOT_CHARGED')) throw new Error('mismatch');
      return r;
    });
  }

  /** Reserve -> one provider call -> record. The same key returns the same request and never calls the provider again. */
  async create(subject: string, body: unknown, key: unknown): Promise<HqCreativeGenerationReceipt> {
    const [input, idempotencyKey] = parse(() => [validateHqCreativeGenerationInput(body), saasUuid(key)] as const);
    const route: CreativeProviderRoute | null = this.connected() ? this.provider.route(input.operationCode, { prompt: input.prompt, format: input.format, units: input.units }) : null;
    if (!route) throw new ServiceUnavailableException({ code: 'CREATIVE_PROVIDER_NOT_CONNECTED' });
    const created = await this.billing.call('createHqCreativeGeneration',
      [subject, JSON.stringify(input), JSON.stringify({ providerId: route.providerId, modelCode: route.modelCode }), idempotencyKey],
      validateHqCreativeGenerationReceipt);
    return this.proceed(subject, created, route);
  }

  /** After a reservation: replay recovery, or one submit / one provider call and its record. */
  private async proceed(subject: string, created: HqCreativeGenerationReceipt, route: CreativeProviderRoute, avatar?: CreativeAvatarLook): Promise<HqCreativeGenerationReceipt> {
    const g = created.generation;
    if (created.replayed) return g.status === 'GENERATING' ? this.recoverInterrupted(subject, created) : created;
    if (g.status !== 'GENERATING') return created;
    if (isAsyncCreativeProviderRuntime(this.provider)) return this.submit(subject, created, route, this.provider, avatar);
    return this.record(subject, g.generationId, await this.invoke(g, route, avatar));
  }

  // ---------- 0723 HQ avatars: one avatar.create generation per look, one avatar.video generation per talking video ----------
  async avatars(subject: string): Promise<HqCreativeAvatarList> {
    const records = await this.billing.call('readHqCreativeAvatars', [subject], validateHqCreativeAvatarRecords);
    try { return validateHqCreativeAvatarList({ provider: this.connected() ? 'CONNECTED' : 'NOT_CONNECTED', ...records }); }
    catch { throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' }); }
  }

  async readAvatar(subject: string, id: unknown): Promise<HqCreativeAvatar> {
    const avatarId = parse(() => saasUuid(id));
    return this.billing.call('readHqCreativeAvatar', [subject, avatarId], (v) => {
      const a = validateHqCreativeAvatar(v); if (a.avatarId.toLowerCase() !== avatarId.toLowerCase()) throw new Error('mismatch'); return a;
    });
  }

  /** Reserve the look -> one provider call with the look -> record -> read the avatar back. Same key = same avatar. */
  async createAvatar(subject: string, body: unknown, key: unknown): Promise<HqCreativeAvatarReceipt> {
    const [input, idempotencyKey] = parse(() => [validateHqCreativeAvatarInput(body), saasUuid(key)] as const);
    allowedPrompt(`${input.name}\n${input.description}`, input.style === 'REALISTIC');
    const route = this.connected() ? this.provider.route(CREATIVE_AVATAR_OPERATION) : null;
    if (!route) throw new ServiceUnavailableException({ code: 'CREATIVE_PROVIDER_NOT_CONNECTED' });
    const created = await this.billing.call('createHqCreativeAvatar',
      [subject, JSON.stringify(input), JSON.stringify({ providerId: route.providerId, modelCode: route.modelCode }), idempotencyKey], validateHqCreativeAvatarReceipt);
    const receipt = await this.proceed(subject, this.asReceipt(created.avatar.generation, created.replayed), route,
      { name: input.name, style: input.style });
    if (receipt.generation.version === created.avatar.generation.version && receipt.generation.status === created.avatar.generation.status) return created;
    return { avatar: await this.readAvatar(subject, created.avatar.avatarId), replayed: created.replayed };
  }

  /** Reserve the video for a READY HQ avatar -> one provider call with the look, its picture and the script -> record. */
  async createAvatarVideo(subject: string, body: unknown, key: unknown): Promise<HqCreativeAvatarVideoReceipt> {
    const [input, idempotencyKey] = parse(() => [validateHqCreativeAvatarVideoInput(body), saasUuid(key)] as const);
    allowedPrompt(input.script);
    const route = this.connected() ? this.provider.route(CREATIVE_AVATAR_VIDEO_OPERATION) : null;
    if (!route) throw new ServiceUnavailableException({ code: 'CREATIVE_PROVIDER_NOT_CONNECTED' });
    // The look, read under the requester's HQ authority before anything is reserved (avatars are immutable); the database
    // create re-checks that the avatar is READY.
    const avatar = await this.readAvatar(subject, input.avatarId);
    const created = await this.billing.call('createHqCreativeAvatarVideo',
      [subject, JSON.stringify(input), JSON.stringify({ providerId: route.providerId, modelCode: route.modelCode }), idempotencyKey], validateHqCreativeAvatarVideoReceipt);
    const imageUrl = created.replayed ? undefined : await this.avatarImageUrl(subject, avatar);
    const receipt = await this.proceed(subject, this.asReceipt(created.video.generation, created.replayed), route,
      { name: avatar.name, style: avatar.style, description: avatar.description, ...(imageUrl ? { imageUrl } : {}) });
    if (receipt.generation.version === created.video.generation.version && receipt.generation.status === created.video.generation.status) return created;
    return validateHqCreativeAvatarVideoReceipt({ video: { ...created.video, generation: receipt.generation, status: hqCreativeAvatarStatus(receipt.generation.status) },
      replayed: created.replayed });
  }

  /**
   * Owner decision 2026-11-29: an avatar is saved once in HON and every model uses that picture. The HQ avatar's stored
   * picture as a 5-minute signed link, read under the requester's HQ authority. None (the provider falls back to its
   * configured presenter) when storage is off, or the picture is synthetic, not approved by a person, or deleted.
   */
  private async avatarImageUrl(subject: string, avatar: HqCreativeAvatar): Promise<string | undefined> {
    if (!this.media || this.media.readiness() !== 'READY') return undefined;
    const asset = avatar.generation.assets.find(a => a.origin === 'PROVIDER' && a.stored && a.mediaType.startsWith('image/') && a.review === 'APPROVED');
    if (!asset) return undefined;
    try {
      const grant = await this.billing.call('authorizeHqCreativeAssetRead', [subject, asset.assetId], validateHqCreativeAssetReadGrant);
      if (grant.assetId.toLowerCase() !== asset.assetId.toLowerCase() || !grant.mediaType.startsWith('image/')) return undefined;
      return await this.media.signedReadUrl(grant.storageKey, CREATIVE_MEDIA_LIMITS.signedReadSeconds);
    } catch {
      emitTelemetry('warn', 'hq_creative.avatar_image_unavailable', { component: 'hq-creative' });
      return undefined;
    }
  }

  // ---------- 0725 HQ digital twins piece 1: own photo + own voice with signed consent; provider-free ----------
  async twins(subject: string): Promise<HqCreativeTwinRecords> {
    return this.billing.call('readHqCreativeTwins', [subject], validateHqCreativeTwinRecords);
  }

  /** The bytes back, for the person in the twin only (the database refuses anybody else). */
  async twinMedia(subject: string, id: unknown, kind: unknown): Promise<HqCreativeTwinMedia> {
    const twinId = parse(() => saasUuid(id));
    if (!(HQ_CREATIVE_TWIN_MEDIA_KINDS as readonly unknown[]).includes(kind)) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    return this.billing.call('readHqCreativeTwinMedia', [subject, twinId, kind as string], (v) => {
      const m = validateHqCreativeTwinMedia(v); if (m.twinId.toLowerCase() !== twinId.toLowerCase() || m.kind !== kind) throw new Error('mismatch'); return m;
    });
  }

  /** Validate the signed consent, strip the photo's embedded metadata (location, camera, comments), check the WAV, store both. */
  async saveTwin(subject: string, body: unknown, key: unknown): Promise<HqCreativeTwinReceipt> {
    const [input, idempotencyKey] = parse(() => [validateHqCreativeTwinInput(body), saasUuid(key)] as const);
    let photo: Buffer;
    try { photo = stripPhotoMetadata(input.photoContentType, Buffer.from(input.photo, 'base64')); }
    catch (error) { if (error instanceof PhotoMetadataError) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); throw error; }
    if (photo.length < HQ_CREATIVE_TWIN_LIMITS.photoMinBytes || photo.length > HQ_CREATIVE_TWIN_LIMITS.photoMaxBytes) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    if (!isHqCreativeTwinWav(Buffer.from(input.voice, 'base64'))) throw new BadRequestException({ code: 'CREATIVE_TWIN_VOICE_INVALID' });
    const { photo: _photo, voice, ...consent } = input;
    return this.billing.call('saveHqCreativeTwin', [subject, JSON.stringify(consent), photo.toString('base64'), voice, idempotencyKey],
      validateHqCreativeTwinReceipt);
  }

  async deleteTwin(subject: string, id: unknown): Promise<HqCreativeTwinDeleted> {
    const twinId = parse(() => saasUuid(id));
    return this.billing.call('deleteHqCreativeTwin', [subject, twinId], (v) => {
      const d = validateHqCreativeTwinDeleted(v); if (d.twin.twinId.toLowerCase() !== twinId.toLowerCase()) throw new Error('mismatch'); return d;
    });
  }

  /** An avatar receipt's generation in the shape the shared create path takes (the budget is not part of an avatar receipt). */
  private asReceipt(generation: HqCreativeGeneration, replayed: boolean): HqCreativeGenerationReceipt {
    return { generation, replayed } as HqCreativeGenerationReceipt;
  }

  private invocation(g: HqCreativeGeneration, route: CreativeProviderRoute, avatar?: CreativeAvatarLook): CreativeInvocation {
    return { ...route, providerRequestId: g.generationId, operationCode: g.operationCode, mediaKind: g.mediaKind, units: g.units, format: g.format, prompt: g.prompt,
      ...(avatar ? { avatar } : {}) };
  }

  /**
   * 0718: permit (the shared platform daily provider limit, decided again at the live clock) -> submit once -> record the
   * provider's job id; the worker records the result. A refused permit records NOT_SENT (the credits come back) and answers
   * with the refusal. Nothing is ever resent: a replay of the same key returns the generation as it is.
   */
  private async submit(subject: string, created: HqCreativeGenerationReceipt, route: CreativeProviderRoute, provider: AsyncCreativeProviderRuntime, avatar?: CreativeAvatarLook): Promise<HqCreativeGenerationReceipt> {
    const g = created.generation;
    try {
      await this.billing.call('beginHqCreativeProviderSubmission', [subject, g.generationId], validateCreativeProviderJobReceipt);
    } catch (refusal) {
      try { await this.record(subject, g.generationId, notSentOutcome('PROVIDER_NOT_CONNECTED')); }
      catch { emitTelemetry('error', 'hq_creative.permit_refusal_unrecorded', { component: 'hq-creative' }); }
      if (refusal instanceof HttpException) throw refusal;
      throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    }
    let providerJobId: string;
    try {
      const answer = await provider.submit(this.invocation(g, route, avatar));
      if (typeof answer?.providerJobId !== 'string' || !CREATIVE_PROVIDER_JOB_ID.test(answer.providerJobId)) return this.record(subject, g.generationId, unknown('UNVERIFIED_RESULT'));
      providerJobId = answer.providerJobId;
    } catch (error) { return this.record(subject, g.generationId, thrownOutcome(error)); }
    try {
      await this.billing.call('recordHqCreativeProviderSubmission', [subject, g.generationId, providerJobId], validateCreativeProviderJobReceipt);
    } catch {
      // The provider has the job but the id was not stored: the job stays PERMITTED and the deadline sweep holds it for the
      // HQ owner after 30 minutes. It is never resent.
      emitTelemetry('error', 'hq_creative.submission_unrecorded', { component: 'hq-creative' });
    }
    return created;
  }

  /** A replay of a request that never got an answer recorded: after the in-flight window it is held for the HQ owner. */
  private async recoverInterrupted(subject: string, replay: HqCreativeGenerationReceipt): Promise<HqCreativeGenerationReceipt> {
    if (Date.now() - Date.parse(replay.generation.createdAt) < CREATIVE_GENERATION_LIMITS.interruptedAfterSeconds * 1000) return replay;
    try { return { ...(await this.record(subject, replay.generation.generationId, unknown('INTERRUPTED'))), replayed: true }; }
    catch (error) { if (error instanceof ConflictException) return replay; throw error; }
  }

  private async invoke(g: HqCreativeGeneration, route: CreativeProviderRoute, avatar?: CreativeAvatarLook): Promise<Outcome> {
    try {
      const result = await this.provider.generate(this.invocation(g, route, avatar));
      return verifiedOutcome(result, g);
    } catch (error) {
      return thrownOutcome(error);
    }
  }

  private record(subject: string, generationId: string, outcome: Outcome): Promise<HqCreativeGenerationReceipt> {
    return this.billing.call('recordHqCreativeGenerationResult', [subject, generationId, JSON.stringify(outcome)], validateHqCreativeGenerationReceipt);
  }
}
