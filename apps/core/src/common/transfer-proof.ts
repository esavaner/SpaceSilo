import { StreamableFile } from '@nestjs/common';
import { transferChunkSize } from '@repo/shared/common';
import type { JwtService } from '@nestjs/jwt';
import type {
  CompleteTransferRequest,
  GallerySnapshotRequest,
  TokenPayload,
  TransferManifestRequest,
} from '@repo/shared/common';
import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import fs from 'node:fs/promises';
import { Err } from './api-message';

export async function readTransferChunk(location: string, size: number, offset: number) {
  if (offset >= size) throw Err.Conflict('api.file.sourceChanged');
  const handle = await fs.open(location, 'r');
  const end = Math.min(size, offset + transferChunkSize) - 1;
  return new StreamableFile(handle.createReadStream({ start: offset, end }), { length: end - offset + 1 });
}

type Proof = { id: string; digest: string; challenge: string };
type SnapshotRequest = TransferManifestRequest | GallerySnapshotRequest;
type Ticket<T extends SnapshotRequest> = T & Proof & { sub: string; revision: string };
const proof = ({ id, digest, challenge }: Proof) => Buffer.from(JSON.stringify([id, digest, challenge]));

// Only the source can authorize cleanup. Pin the destination key and the exact source revision.
export function transferChallenge(
  jwt: JwtService,
  audience: string,
  dto: SnapshotRequest,
  user: TokenPayload,
  { digest, revision }: { digest: string; revision: string }
) {
  const challenge = randomUUID();
  const ticket =
    dto.action === 'move'
      ? jwt.sign({ ...dto, sub: user.sub, challenge, digest, revision }, { audience, expiresIn: '24h' })
      : undefined;
  return { challenge, ticket };
}

export function signTransfer(request: Proof, privateKey: string) {
  return sign(null, proof(request), privateKey).toString('base64url');
}

// Each source pins the destination session key in a short-lived, resource-specific ticket.
export function verifyTransfer<T extends SnapshotRequest>(
  jwt: JwtService,
  audience: string,
  dto: CompleteTransferRequest,
  user: TokenPayload
) {
  try {
    const ticket = jwt.verify<Ticket<T>>(dto.ticket, { audience });
    const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: ticket.publicKey } });
    if (
      ticket.sub === user.sub &&
      ticket.action === 'move' &&
      verify(null, proof(ticket), key, Buffer.from(dto.signature, 'base64url'))
    )
      return ticket;
  } catch {
    // Malformed keys, expired tickets and mismatched proofs have the same public error.
  }
  throw Err.Conflict('api.file.verificationFailed');
}
