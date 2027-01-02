import type { Request, Response } from 'express';
import {
  createCipheriv,
  createDecipheriv,
  hash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import {
  API_PREFIX_PATH,
  BASE64URL_32_BYTES,
  DEFAULT_MIME_TYPE,
  isRecord,
  isNonNegativeSafeInteger,
} from '@repo/shared/common';
import type { Backup } from '@repo/shared/server';
import { Err } from './api-message';
import { environment } from './env.validation';
import type { PrismaService } from './prisma.service';
import { readBody } from './utils';

export type BackupCall = <T>(op: string, data: unknown, bytes?: Buffer) => Promise<T>;

export class BackupPeerError extends Error {
  constructor(
    readonly reason:
      | 'api.backup.lowSpace'
      | 'api.backup.allowance'
      | 'api.backup.accounting'
      | 'api.backup.spaceUnavailable'
      | 'api.backup.approvalExpired'
      | 'api.backup.damaged',
    readonly shortfallBytes?: number
  ) {
    super(reason);
  }
}

const invalid = () => Err.Forbidden('api.backup.peer');
const maxMetadata = 256 * 1024;
const maxBytes = 4 * 1024 * 1024;
const clockSkew = 5 * 60_000;
const route = API_PREFIX_PATH + '/backups/peer';
const bodyHash = (bytes: Buffer) => hash('sha256', bytes, 'base64url');

function wrappingKey(pairId: string) {
  return hkdfSync('sha256', environment.jwtSecret, pairId, 'Stowfinch backup private key v1', 32);
}

// Only the public halves travel through the two authenticated admin sessions.
export function createBackupKeys(pairId: string) {
  const keys = generateKeyPairSync('x25519');
  const publicKey = keys.publicKey.export({ format: 'jwk' }).x!;
  const iv = randomBytes(12);
  const seal = createCipheriv('aes-256-gcm', wrappingKey(pairId), iv);
  seal.setAAD(Buffer.from(publicKey));
  const secret = keys.privateKey.export({ format: 'der', type: 'pkcs8' });
  const sealedKey = Buffer.concat([iv, seal.update(secret), seal.final(), seal.getAuthTag()]).toString('base64url');
  return { publicKey, sealedKey };
}

export function pairKey(backup: Pick<Backup, 'sealedKey' | 'pairId' | 'publicKey' | 'peerKey'>) {
  try {
    const { pairId, sealedKey, publicKey, peerKey } = backup;
    if (!sealedKey || !peerKey || !BASE64URL_32_BYTES.test(peerKey) || peerKey === publicKey) throw invalid();
    const raw = Buffer.from(sealedKey, 'base64url');
    const open = createDecipheriv('aes-256-gcm', wrappingKey(pairId), raw.subarray(0, 12));
    open.setAAD(Buffer.from(publicKey));
    open.setAuthTag(raw.subarray(-16));
    const key = Buffer.concat([open.update(raw.subarray(12, -16)), open.final()]);
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key, format: 'der', type: 'pkcs8' }),
      publicKey: createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'X25519', x: peerKey } }),
    });
    return Buffer.from(hkdfSync('sha256', shared, pairId, 'Stowfinch backup HMAC v1', 32));
  } catch {
    throw invalid();
  }
}

// A stale source cannot run after an edit, even if the second admin request failed.
export function approval(backup: Backup) {
  return JSON.stringify([
    backup.pairId,
    backup.sourceServerBaseUrl,
    backup.sourceServerKey,
    backup.sourceServerLabel,
    backup.destinationServerBaseUrl,
    backup.destinationServerKey,
    backup.destinationServerLabel,
    backup.schedule,
    backup.active,
    backup.copyFiles,
    backup.copyPhotos,
    backup.copyNotes,
    backup.daily,
    backup.weekly,
    backup.monthly,
    // Keep the original signed approval for category-only pairs.
    ...(backup.entireLibrary ? ['entireLibrary'] : []),
  ]);
}

function sign(key: Buffer, ...fields: string[]) {
  return createHmac('sha256', key).update(JSON.stringify(fields)).digest('base64url');
}

function check(actual: string | null | undefined, expected: string) {
  if (
    !actual ||
    Buffer.byteLength(actual) !== expected.length ||
    !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  ) {
    throw invalid();
  }
}

type Peer = Parameters<typeof pairKey>[0] & { approval: string; route: string };

export function peerCall(backup: Backup, signal?: AbortSignal): BackupCall {
  return signedCall({ ...backup, approval: approval(backup), route }, backup.destinationServerBaseUrl, signal);
}

export function signedCall(backup: Peer, server: string, signal?: AbortSignal): BackupCall {
  const key = pairKey(backup);
  const { route } = backup;
  const url = new URL(server + route);
  if (url.protocol !== 'https:') throw Err.BadRequest('api.backup.https');
  return async <T>(op: string, data: unknown, bytes?: Buffer) => {
    if (signal?.aborted) throw Err.ServiceUnavailable('api.backup.interrupted');
    const metadata = Buffer.from(JSON.stringify(data));
    if (metadata.length > maxMetadata || (bytes && bytes.length > maxBytes)) throw invalid();
    const body = bytes ? Buffer.concat([metadata, bytes]) : metadata;
    const time = String(Date.now());
    const nonce = randomUUID();
    const length = String(metadata.length);
    const digest = bodyHash(body);
    const signature = sign(key, 'POST', route, backup.approval, op, time, nonce, length, digest);
    const deadline = AbortSignal.timeout(120_000);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      // Only the configured HTTPS origin. Never follow redirects or forward an admin token.
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request(
          url,
          {
            method: 'POST',
            rejectUnauthorized: true,
            signal: abort,
            headers: {
              'Content-Type': DEFAULT_MIME_TYPE,
              'Content-Length': body.length,
              'X-Backup-Pair': backup.pairId,
              'X-Backup-Time': time,
              'X-Backup-Nonce': nonce,
              'X-Backup-Op': op,
              'X-Backup-Length': length,
              'X-Backup-Digest': digest,
              'X-Backup-Signature': signature,
            },
          },
          resolve
        );
        req.on('error', reject);
        req.end(body);
      });
      const result = await readBody(res, maxBytes + maxMetadata, invalid);
      if (res.statusCode !== 200) throw invalid();
      const kind = String(res.headers['x-backup-kind']);
      check(String(res.headers['x-backup-signature']), sign(key, 'receipt', signature, kind, bodyHash(result)));
      if (kind === 'error') {
        const detail: unknown = JSON.parse(result.toString('utf8'));
        const reason = isRecord(detail) ? detail.reason : detail;
        const shortage =
          isRecord(detail) && isNonNegativeSafeInteger(detail.shortfallBytes) ? detail.shortfallBytes : undefined;
        if (
          reason === 'api.backup.allowance' ||
          reason === 'api.backup.accounting' ||
          reason === 'api.backup.lowSpace' ||
          reason === 'api.backup.spaceUnavailable' ||
          reason === 'api.backup.approvalExpired' ||
          reason === 'api.backup.damaged'
        )
          throw new BackupPeerError(reason, shortage);
        throw invalid();
      }
      return (kind === 'bytes' ? result : JSON.parse(result.toString('utf8'))) as T;
    } catch (error) {
      if (error instanceof BackupPeerError)
        throw Object.assign(Err.ServiceUnavailable(error.reason), { shortfallBytes: error.shortfallBytes });
      if (deadline.aborted || signal?.aborted) throw Err.ServiceUnavailable('api.backup.timeout');
      throw Err.ServiceUnavailable('api.backup.peer');
    }
  };
}

export async function receivePeer(
  prisma: PrismaService,
  backup: Backup,
  req: Request,
  res: Response,
  handle: (op: string, data: unknown, bytes: Buffer) => Promise<unknown>
) {
  if (
    backup.direction !== 'incoming' ||
    backup.frozen ||
    backup.unlinked ||
    (backup.pending && req.get('x-backup-op') !== 'confirm')
  )
    throw invalid();
  return receiveSigned(prisma, { ...backup, approval: approval(backup), route }, req, res, handle);
}

export async function receiveSigned(
  prisma: PrismaService,
  backup: Peer,
  req: Request,
  res: Response,
  handle: (op: string, data: unknown, bytes: Buffer) => Promise<unknown>
) {
  const { route } = backup;
  const time = req.get('x-backup-time') ?? '';
  const nonce = req.get('x-backup-nonce') ?? '';
  const op = req.get('x-backup-op') ?? '';
  const length = req.get('x-backup-length') ?? '';
  const digest = req.get('x-backup-digest') ?? '';
  if (
    !req.is(DEFAULT_MIME_TYPE) ||
    !/^\d{13}$/.test(time) ||
    Math.abs(Date.now() - Number(time)) > clockSkew ||
    !/^[a-f0-9-]{36}$/.test(nonce) ||
    !/^\d{1,6}$/.test(length) ||
    Number(length) > maxMetadata
  )
    throw invalid();

  const key = pairKey(backup);
  const signature = sign(key, 'POST', route, backup.approval, op, time, nonce, length, digest);
  check(req.get('x-backup-signature'), signature);
  const claim = await prisma.backupNonce.createMany({
    data: [{ nonce, expiresAt: new Date(Number(time) + clockSkew) }],
    skipDuplicates: true,
  });
  if (!claim.count) throw invalid();
  const timer = setTimeout(() => req.destroy(), 120_000);
  const body = await readBody(req, Number(length) + maxBytes, invalid).finally(() => clearTimeout(timer));
  check(digest, bodyHash(body));
  let data: unknown;
  try {
    data = JSON.parse(body.toString('utf8', 0, Number(length)));
  } catch {
    throw invalid();
  }
  // Only these public failures travel as authenticated receipts. Never forward a filesystem error.
  const output = await handle(op, data, body.subarray(Number(length))).catch((error) => {
    if (error instanceof BackupPeerError) return error;
    throw error;
  });
  const kind = output instanceof BackupPeerError ? 'error' : Buffer.isBuffer(output) ? 'bytes' : 'json';
  const value =
    output instanceof BackupPeerError
      ? output.shortfallBytes
        ? { reason: output.reason, shortfallBytes: output.shortfallBytes }
        : output.reason
      : output;
  const result = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value ?? null));
  if (result.length > maxBytes + maxMetadata) throw invalid();
  res.set('X-Backup-Kind', kind);
  res.set('X-Backup-Signature', sign(key, 'receipt', signature, kind, bodyHash(result)));
  res.type(DEFAULT_MIME_TYPE).status(200).send(result);
}
