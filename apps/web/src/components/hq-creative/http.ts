import { SAAS_COMMANDS, saasUuid, validateCreativeAssetView, validateHqCreativeAssetDeletion, validateHqCreativeAssetReview,
  validateHqCreativeAssetReviewInput, validateHqCreativeBudgetInput, validateHqCreativeBudgetReceipt, validateHqCreativeGenerationInput,
  validateHqCreativeGenerationReceipt, validateHqCreativeResolveInput, validateHqCreativeStudio,
  type HqCreativeBudgetInput, type HqCreativeBudgetReceipt, type HqCreativeGenerationInput, type HqCreativeGenerationReceipt,
  type CreativeAssetView, type HqCreativeAssetDeletion, type HqCreativeAssetReviewResult, type HqCreativeResolveInput,
  type HqCreativeStudio, validateHqCreativeAvatarInput, validateHqCreativeAvatarList, validateHqCreativeAvatarReceipt,
  validateHqCreativeAvatarVideoInput, validateHqCreativeAvatarVideoReceipt, type HqCreativeAvatarInput, type HqCreativeAvatarList,
  type HqCreativeAvatarReceipt, type HqCreativeAvatarVideoInput, type HqCreativeAvatarVideoReceipt, validateHqCreativeTwinDeleted,
  validateHqCreativeTwinInput, validateHqCreativeTwinMedia, validateHqCreativeTwinReceipt, validateHqCreativeTwinRecords, type HqCreativeTwinDeleted,
  type HqCreativeTwinInput, type HqCreativeTwinMedia, type HqCreativeTwinMediaKind, type HqCreativeTwinReceipt, type HqCreativeTwinRecords } from '@hon/contracts';
import { MarketingError, marketingCommand, marketingRead, type Owned } from '../hq-marketing/http';

/**
 * HQ Creative Studio (M2, 0253). Same transport rules as HQ campaigns: same origin, no-store reads, the human-command
 * marker and an Idempotency-Key on every command. The database decides HQ authority, the cap and every rule. The server
 * chooses the provider; with none connected a request is refused before anything is reserved.
 */
export type HqCreativeReceipt = HqCreativeGenerationReceipt | HqCreativeBudgetReceipt | HqCreativeAssetDeletion | HqCreativeAssetReviewResult
  | HqCreativeAvatarReceipt | HqCreativeAvatarVideoReceipt | HqCreativeTwinReceipt | HqCreativeTwinDeleted;
const id = (value: unknown): string => { try { return saasUuid(value); } catch { throw new MarketingError('INVALID'); } };

export const creativeApi = {
  studio(signal: AbortSignal, owned: Owned): Promise<HqCreativeStudio> {
    return marketingRead('/api/v1/hq/marketing/creative', signal, owned, validateHqCreativeStudio);
  },
  /** One request attempt. The same key and body replay the saved answer and never call the provider again. */
  async create(input: HqCreativeGenerationInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeGenerationReceipt> {
    let body: HqCreativeGenerationInput;
    try { body = validateHqCreativeGenerationInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand('/api/v1/hq/marketing/creative/generations', SAAS_COMMANDS.createHqCreativeGeneration, body, key, signal, owned,
      validateHqCreativeGenerationReceipt), g = r.generation;
    if (g.operationCode !== body.operationCode || g.units !== body.units || g.format !== body.format || g.prompt !== body.prompt
      || (g.campaign?.campaignId.toLowerCase() ?? null) !== body.campaignId) throw new MarketingError('UNKNOWN');
    return r;
  },
  async setBudget(input: HqCreativeBudgetInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeBudgetReceipt> {
    let body: HqCreativeBudgetInput;
    try { body = validateHqCreativeBudgetInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand('/api/v1/hq/marketing/creative/budget', SAAS_COMMANDS.setHqCreativeBudget, body, key, signal, owned, validateHqCreativeBudgetReceipt);
    if (r.budget.periodStart !== body.periodStart || r.budget.creditCap !== body.creditCap) throw new MarketingError('UNKNOWN');
    return r;
  },
  async resolve(generationId: string, input: HqCreativeResolveInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeGenerationReceipt> {
    const gid = id(generationId);
    let body: HqCreativeResolveInput;
    try { body = validateHqCreativeResolveInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand(`/api/v1/hq/marketing/creative/generations/${gid}/resolution`, SAAS_COMMANDS.resolveHqCreativeGeneration, body, key, signal,
      owned, validateHqCreativeGenerationReceipt);
    if (r.generation.generationId.toLowerCase() !== gid || r.generation.status !== (body.resolution === 'SUCCEEDED' ? 'RESOLVED_CHARGED' : 'RESOLVED_NOT_CHARGED'))
      throw new MarketingError('UNKNOWN');
    return r;
  },
  /** 0718: a 5-minute private link to one stored provider result. The server checks HQ marketing access and the asset row. */
  async viewAsset(assetId: string, signal: AbortSignal, owned: Owned): Promise<CreativeAssetView> {
    const aid = id(assetId);
    const v = await marketingRead(`/api/v1/hq/marketing/creative/assets/${aid}/view`, signal, owned, validateCreativeAssetView);
    if (v.assetId.toLowerCase() !== aid) throw new MarketingError('UNKNOWN');
    return v;
  },
  /** Delete stops every read at once; repeating it only retries removing the file. */
  async deleteAsset(assetId: string, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeAssetDeletion> {
    const aid = id(assetId);
    const r = await marketingCommand(`/api/v1/hq/marketing/creative/assets/${aid}/delete`, SAAS_COMMANDS.deleteHqCreativeAsset, {}, key, signal, owned,
      validateHqCreativeAssetDeletion);
    if (r.assetId.toLowerCase() !== aid) throw new MarketingError('UNKNOWN');
    return r;
  },
  /** A person approves or rejects a real provider result once; the same decision again answers with the saved one. */
  async reviewAsset(assetId: string, decision: 'APPROVED' | 'REJECTED', key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeAssetReviewResult> {
    const aid = id(assetId);
    let body: { decision: 'APPROVED' | 'REJECTED' };
    try { body = validateHqCreativeAssetReviewInput({ decision }); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand(`/api/v1/hq/marketing/creative/assets/${aid}/review`, SAAS_COMMANDS.reviewHqCreativeAsset, body, key, signal, owned,
      validateHqCreativeAssetReview);
    if (r.assetId.toLowerCase() !== aid || r.review !== decision) throw new MarketingError('UNKNOWN');
    return r;
  },
  /** 0723: HON's own presenter looks and talking videos, newest first. */
  avatars(signal: AbortSignal, owned: Owned): Promise<HqCreativeAvatarList> {
    return marketingRead('/api/v1/hq/marketing/creative/avatars', signal, owned, validateHqCreativeAvatarList);
  },
  /** One look request. The server picks the operation, units and provider; the same key and body replay the saved answer. */
  async createAvatar(input: HqCreativeAvatarInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeAvatarReceipt> {
    let body: HqCreativeAvatarInput;
    try { body = validateHqCreativeAvatarInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand('/api/v1/hq/marketing/creative/avatars', SAAS_COMMANDS.createHqCreativeAvatar, body, key, signal, owned,
      validateHqCreativeAvatarReceipt);
    if (r.avatar.name !== body.name || r.avatar.style !== body.style || r.avatar.description !== body.description) throw new MarketingError('UNKNOWN');
    return r;
  },
  /** One talking video from a ready look, one unit per second. */
  async createAvatarVideo(input: HqCreativeAvatarVideoInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeAvatarVideoReceipt> {
    let body: HqCreativeAvatarVideoInput;
    try { body = validateHqCreativeAvatarVideoInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand('/api/v1/hq/marketing/creative/avatar-videos', SAAS_COMMANDS.createHqCreativeAvatarVideo, body, key, signal, owned,
      validateHqCreativeAvatarVideoReceipt), v = r.video;
    if (v.avatarId.toLowerCase() !== body.avatarId.toLowerCase() || v.script !== body.script || v.seconds !== body.seconds || v.format !== body.format)
      throw new MarketingError('UNKNOWN');
    return r;
  },
  /** 0724: saved digital twins (never the bytes). */
  twins(signal: AbortSignal, owned: Owned): Promise<HqCreativeTwinRecords> {
    return marketingRead('/api/v1/hq/marketing/creative/twins', signal, owned, validateHqCreativeTwinRecords);
  },
  /** The person's own photo or recording back; the server refuses anybody else. */
  async twinMedia(twinId: string, kind: HqCreativeTwinMediaKind, signal: AbortSignal, owned: Owned): Promise<HqCreativeTwinMedia> {
    const tid = id(twinId);
    const m = await marketingRead(`/api/v1/hq/marketing/creative/twins/${tid}/media/${kind}`, signal, owned, validateHqCreativeTwinMedia);
    if (m.twinId.toLowerCase() !== tid || m.kind !== kind) throw new MarketingError('UNKNOWN');
    return m;
  },
  /** Save the signer's own photo and recording with their consent; the same key and body replay the saved answer. */
  async saveTwin(input: HqCreativeTwinInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeTwinReceipt> {
    let body: HqCreativeTwinInput;
    try { body = validateHqCreativeTwinInput(input); } catch { throw new MarketingError('INVALID'); }
    const r = await marketingCommand('/api/v1/hq/marketing/creative/twins', SAAS_COMMANDS.saveHqCreativeTwin, body, key, signal, owned, validateHqCreativeTwinReceipt);
    if (r.twin.name !== body.name || r.twin.signatureName !== body.signatureName || r.twin.voiceTranscript !== body.voiceTranscript) throw new MarketingError('UNKNOWN');
    return r;
  },
  /** Erase the photo and recording now; the signed consent stays as a record. */
  async deleteTwin(twinId: string, key: string, signal: AbortSignal, owned: Owned): Promise<HqCreativeTwinDeleted> {
    const tid = id(twinId);
    const r = await marketingCommand(`/api/v1/hq/marketing/creative/twins/${tid}/delete`, SAAS_COMMANDS.deleteHqCreativeTwin, {}, key, signal, owned,
      validateHqCreativeTwinDeleted);
    if (r.twin.twinId.toLowerCase() !== tid) throw new MarketingError('UNKNOWN');
    return r;
  },
};
export type CreativeApi = typeof creativeApi;
