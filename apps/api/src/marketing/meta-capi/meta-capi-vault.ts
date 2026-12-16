import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { META_ACCESS_TOKEN } from '@hon/contracts';

/**
 * 0801: a school's Meta access token. Plain text exists only in API memory; the database sees the sealed text.
 * AES-256-GCM with a fresh 96-bit IV per seal; the key id, the school and the dataset are authenticated data, so a sealed
 * token copied to another school or dataset never opens.
 */
export interface MetaTokenBinding { schoolId: string; datasetId: string }
export interface SealedMetaToken { sealed: string; keyId: string; hint: string; digest: string }

const KEY_ID = /^[a-z0-9-]{1,40}$/;
const SEALED = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/;
function refuse(): never { throw new Error('META_CAPI_VAULT_REFUSED'); }
function aad(binding: MetaTokenBinding, keyId: string): Buffer {
  return Buffer.from(`hon-meta-capi-token:v1:${keyId}:${binding.schoolId.toLowerCase()}:${binding.datasetId}`, 'utf8');
}

export class MetaCapiVault {
  constructor(private readonly key: Buffer, readonly keyId: string) {
    if (key.length !== 32 || !KEY_ID.test(keyId)) refuse();
  }

  seal(binding: MetaTokenBinding, token: string): SealedMetaToken {
    if (typeof token !== 'string' || !META_ACCESS_TOKEN.test(token)) refuse();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(aad(binding, this.keyId));
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return { sealed: `v1.${iv.toString('base64url')}.${body.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`,
      keyId: this.keyId, hint: token.slice(-4), digest: createHash('sha256').update(token, 'utf8').digest('hex') };
  }

  open(binding: MetaTokenBinding, keyId: string, sealed: string): string {
    const parts = typeof sealed === 'string' && sealed.length <= 4096 ? SEALED.exec(sealed) : null;
    if (keyId !== this.keyId || !parts) refuse();
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(parts[1]!, 'base64url'));
      decipher.setAAD(aad(binding, keyId));
      decipher.setAuthTag(Buffer.from(parts[3]!, 'base64url'));
      const token = Buffer.concat([decipher.update(Buffer.from(parts[2]!, 'base64url')), decipher.final()]).toString('utf8');
      if (!META_ACCESS_TOKEN.test(token)) refuse();
      return token;
    } catch { return refuse(); }
  }
}

/** The configured vault (HON_META_CAPI_VAULT_KEY: 32 bytes base64, HON_META_CAPI_VAULT_KEY_ID), or null. */
export function metaCapiVaultFromEnvironment(env: Record<string, string | undefined>): MetaCapiVault | null {
  const encoded = env.HON_META_CAPI_VAULT_KEY ?? '', keyId = env.HON_META_CAPI_VAULT_KEY_ID ?? '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded) || !KEY_ID.test(keyId)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 ? new MetaCapiVault(key, keyId) : null;
}
/** Whether this server sends to Meta: owner approval plus a vault and the worker login. */
export function metaCapiSending(env: Record<string, string | undefined>): boolean {
  return env.HON_META_CAPI_APPROVED === 'true' && !!env.HON_COMMUNICATION_WORKER_DATABASE_URL && metaCapiVaultFromEnvironment(env) !== null;
}
