import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit, StreamableFile } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  CommitTransferRequest,
  CompleteTransferRequest,
  LocalTransferRequest,
  PrepareTransferEntryRequest,
  ReadTransferChunkRequest,
  StartFileTransferRequest,
  TokenPayload,
  TransferManifestRequest,
  TransferReceipt,
  TransferSnapshot,
  WriteTransferChunkRequest,
} from '@repo/shared/server';
import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { Err } from '@/common/api-message';
import { fileManifest, fileVersion, listingVersion } from '@/common/file-manifest';
import { publish } from '@/common/file-operations';
import { assertSameEntry, childPath, FileScope, reserveDirectoryForMove } from '@/common/file-scope';
import { assertValidGroupId, fileUri } from '@/common/group-path';
import { hashFile } from '@/common/media-assets';
import {
  checkedPath,
  purgeExpiredTransfers,
  stagedEntry,
  startStaging,
  withStaging,
  type TransferStaging,
} from '@/common/transfer-staging';
import { FilesService } from './files.service';
import { FileStorageService } from './file-storage.service';
import { GroupAccess, GroupAccessService } from './group-access.service';
import { SettingsService } from './settings.service';

const chunkSize = 2 * 1024 * 1024;
const audience = 'spacesilo-file-transfer';
const proof = (id: string, digest: string, challenge: string) => Buffer.from(JSON.stringify([id, digest, challenge]));
const invalid = () => Err.Conflict('api.file.verificationFailed');
type Ticket = TransferManifestRequest & { sub: string; digest: string; revision: string; challenge: string };

@Injectable()
export class FileTransferService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly files: FilesService,
    private readonly usage: FileStorageService,
    private readonly access: GroupAccessService,
    private readonly settings: SettingsService,
    private readonly jwt: JwtService
  ) {}

  onModuleInit() {
    const clean = () => void purgeExpiredTransfers().catch(() => Logger.warn('Could not clean expired file transfers'));
    clean();
    this.timer = setInterval(clean, 60 * 60 * 1000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private check(user: TokenPayload, groupId: string, action: 'move' | 'copy' = 'move') {
    assertValidGroupId(groupId);
    return this.access.assert(user, groupId, action === 'copy' ? GroupAccess.read : GroupAccess.edit);
  }

  private limit(size: number) {
    const max = this.settings.getMaxUploadSize();
    if (size > max) throw Err.FileTooLarge(max);
  }

  async start(dto: StartFileTransferRequest, user: TokenPayload) {
    await this.check(user, dto.groupId);
    const dir = checkedPath(dto.groupId, dto.newPath);
    if (!dto.name.trim() || path.posix.basename(dto.name) !== dto.name) throw Err.BadRequest('api.filesInvalidPath');
    fileUri(dto.groupId, dir, dto.name);
    using scope = new FileScope();
    const parent = scope.directory(dto.groupId, dir, !dir);
    childPath(parent.path, dto.name);
    return { ...startStaging(dto, user.sub), maxBytes: this.settings.getMaxUploadSize() };
  }

  async snapshot(dto: TransferManifestRequest, user: TokenPayload, signal: AbortSignal): Promise<TransferSnapshot> {
    const { groupId, fileUri: uri, action } = dto;
    await this.check(user, groupId, action);
    using scope = new FileScope();
    const entry = scope.entry(groupId, checkedPath(groupId, uri));
    if (dto.version && listingVersion(entry.stats) !== dto.version) throw Err.Conflict('api.file.sourceChanged');
    const manifest = await fileManifest(entry, signal);
    await this.check(user, groupId, action);
    const challenge = randomUUID();
    // Only the source can authorize cleanup. Pin the destination's per-session
    // verification key here. The ticket stays between this server and its client.
    const ticket =
      action === 'move'
        ? this.jwt.sign(
            {
              ...dto,
              sub: user.sub,
              challenge,
              digest: manifest.digest,
              revision: manifest.revision,
            } satisfies Ticket,
            { audience, expiresIn: '24h' }
          )
        : undefined;
    return { ...manifest, challenge, ticket };
  }

  async read(dto: ReadTransferChunkRequest, user: TokenPayload) {
    await this.check(user, dto.groupId, dto.action);
    using scope = new FileScope();
    const file = scope.entry(dto.groupId, checkedPath(dto.groupId, dto.fileUri));
    if (!file.stats.isFile() || dto.offset >= file.stats.size) throw Err.Conflict('api.file.sourceChanged');
    const handle = await fs.promises.open(file.path, 'r');
    const end = Math.min(file.stats.size, dto.offset + chunkSize) - 1;
    return new StreamableFile(handle.createReadStream({ start: dto.offset, end }), { length: end - dto.offset + 1 });
  }

  private receive<T>(id: string, user: TokenPayload, work: (session: TransferStaging) => Promise<T>) {
    return withStaging(id, user.sub, async (session) => {
      await this.check(user, session.target.groupId);
      return work(session);
    });
  }

  prepare(dto: PrepareTransferEntryRequest, user: TokenPayload, signal: AbortSignal) {
    return this.receive(dto.id, user, async (session) => {
      session.assertOpen();
      this.limit(dto.size);
      using scope = new FileScope();
      const { name, location, parent } = stagedEntry(
        scope,
        session.folder,
        checkedPath(session.target.groupId, dto.path)
      );
      const directory = dto.sha256 === null;
      if (!fs.lstatSync(location, { throwIfNoEntry: false })) {
        if (directory) fs.mkdirSync(location);
        else fs.writeFileSync(location, '', { flag: 'wx' });
        return { offset: 0 };
      }
      const entry = scope.child(parent, name);
      if (entry.stats.isDirectory() !== directory) throw invalid();
      if (directory) return { offset: 0 };
      const offset = entry.stats.size;
      // Only a private partial can be reset. A full but corrupt file cannot
      // otherwise make progress on retry.
      if (offset > dto.size || (offset === dto.size && (await hashFile(entry.path, 'sha256', signal)) !== dto.sha256)) {
        await fs.promises.truncate(entry.path, 0);
        return { offset: 0 };
      }
      return { offset };
    });
  }

  write(dto: WriteTransferChunkRequest, user: TokenPayload, request: Request) {
    return this.receive(dto.id, user, async (session) => {
      session.assertOpen();
      using scope = new FileScope();
      const { name, parent } = stagedEntry(scope, session.folder, checkedPath(session.target.groupId, dto.path));
      const entry = scope.child(parent, name);
      if (!entry.stats.isFile() || entry.stats.size !== dto.offset) throw Err.Conflict('api.upload.offset');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > chunkSize) throw Err.BadRequest('api.upload.chunkSize');
        chunks.push(chunk);
      }
      if (!size) throw Err.BadRequest('api.upload.noChunk');
      this.limit(size + dto.offset);
      await fs.promises.appendFile(entry.path, Buffer.concat(chunks));
      return { offset: dto.offset + size };
    });
  }

  commit(dto: CommitTransferRequest, user: TokenPayload, signal: AbortSignal): Promise<TransferReceipt> {
    return this.receive(dto.id, user, async (session) => {
      const { groupId, name, newPath, privateKey } = session.target;
      const operation = JSON.stringify([dto.digest, dto.challenge]);
      let filePath: string;
      using scope = new FileScope();
      const staged = childPath(session.folder.path, 'item');
      let verified: { filePath: string; version: string } | undefined;
      {
        using check = new FileScope();
        const previous = session.published(check, operation, staged);
        if (previous) {
          // A cleanup retry must verify the published tree again.
          if (previous.entry.stats.isDirectory()) reserveDirectoryForMove(previous.entry);
          const current = await fileManifest(previous.entry, signal);
          if (current.digest !== dto.digest) throw invalid();
          await this.check(user, groupId);
          verified = { filePath: previous.filePath, version: fileVersion(previous.entry.stats) };
        }
      }
      if (verified) {
        filePath = verified.filePath;
        if (fileVersion(scope.entry(groupId, filePath).stats) !== verified.version) throw invalid();
      } else {
        const parent = scope.directory(groupId, newPath);
        const delta = { count: 0, bytes: 0 };
        let directory: boolean;
        {
          using check = new FileScope();
          const item = check.child(session.folder, 'item');
          directory = item.stats.isDirectory();
          const manifest = await fileManifest(item, signal);
          if (manifest.digest !== dto.digest) throw invalid();
          await this.check(user, groupId);
          for (const entry of manifest.entries) {
            if (entry.sha256 === null) continue;
            this.limit(entry.size);
            delta.count++;
            delta.bytes += entry.size;
          }
        }
        signal.throwIfAborted();
        assertSameEntry(parent.stats, scope.directory(groupId, newPath).stats);
        const saved = publish(staged, parent, name, directory, dto.conflict === 'rename', session.record(operation));
        this.usage.change(groupId, delta);
        filePath = path.posix.join(newPath, saved);
      }
      const signature = sign(null, proof(dto.id, dto.digest, dto.challenge), privateKey).toString('base64url');
      return { filePath, digest: dto.digest, signature };
    });
  }

  async complete(dto: CompleteTransferRequest, user: TokenPayload, signal: AbortSignal) {
    let ticket: Ticket;
    try {
      ticket = this.jwt.verify<Ticket>(dto.ticket, { audience });
      const { publicKey, id, digest, challenge } = ticket;
      const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: publicKey } });
      if (
        ticket.sub !== user.sub ||
        ticket.action !== 'move' ||
        !verify(null, proof(id, digest, challenge), key, Buffer.from(dto.signature, 'base64url'))
      )
        throw invalid();
    } catch {
      throw invalid();
    }
    const { groupId, fileUri, revision, digest, challenge: trashId } = ticket;
    await this.files.remove({ groupId, fileUri }, user, { trashId, revision, digest, signal });
    return { moved: true };
  }

  local(dto: LocalTransferRequest, user: TokenPayload, signal: AbortSignal) {
    return this.receive(dto.id, user, async (session) => {
      const { groupId: destinationGroupId, action, name, newPath } = session.target;
      const { groupId, fileUri } = dto;
      await this.check(user, groupId);
      using scope = new FileScope();
      const operation = JSON.stringify(['local', groupId, fileUri]);
      const previous = session.published(scope, operation);
      if (previous) return { filePath: previous.filePath };
      return this.files.transfer(
        { groupId, fileUri, name, newPath, destinationGroupId, conflict: dto.conflict },
        user,
        action === 'copy',
        (candidate, source) => {
          signal.throwIfAborted();
          return session.record(operation)(candidate, source);
        },
        dto.version
      );
    });
  }
}
