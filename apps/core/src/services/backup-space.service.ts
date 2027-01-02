import { Injectable } from '@nestjs/common';
import {
  isNonNegativeSafeInteger,
  transferChunkSize,
  type BackupAllowance,
  type BackupSpaceResponse,
} from '@repo/shared/common';
import type { Backup } from '@repo/shared/server';
import fs from 'node:fs/promises';
import { Err } from '../common/api-message';
import { BackupPeerError } from '../common/backup-peer';
import { accountingError, entryBytes, type SpaceLease } from '../common/backup-usage';
import { BackupQueue } from '../common/backup-work';
import { environment } from '../common/env.validation';
import { PrismaService } from '../common/prisma.service';
import { resolveStorageNamespacePath } from '../common/shelf-path';
import { ignoreMissing } from '../common/utils';

const MiB = 1024 * 1024;
const requestBudget = transferChunkSize + 2 * MiB;
type Totals = Pick<
  BackupAllowance,
  'committedBytes' | 'temporaryBytes' | 'reservedBytes' | 'otherCommitmentsBytes' | 'uncertain' | 'allowanceMiB'
>;

async function availableBytes(pair?: string) {
  try {
    const root = resolveStorageNamespacePath('_backups', ...(pair ? [pair] : []));
    const tree = await fs.statfs(root, { bigint: true }).catch(ignoreMissing);
    if (!tree && pair) return null;
    const stats = tree ?? (await fs.statfs(environment.storagePath, { bigint: true }));
    const blockSize = stats.frsize || stats.bsize;
    if (blockSize <= 0n || stats.bavail < 0n) return null;
    return { free: Math.min(Number.MAX_SAFE_INTEGER, Number(stats.bavail * blockSize)), fallback: !tree };
  } catch {
    return null;
  }
}

@Injectable()
export class BackupSpaceService {
  private reserveMiB!: number;
  private available: number | null = null;
  private admitted = 0;
  private finished = 0;
  private readonly decisions = new BackupQueue(1);

  constructor(private readonly prisma: PrismaService) {}

  async initialize() {
    const settings = await this.prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });
    this.reserveMiB = settings.backupReserveMiB;
  }

  // Aggregate in PostgreSQL so a chunk never loads all past pair records.
  // An unlinked pair releases only the unused promise, never its occupied bytes.
  private async totals(key: string) {
    const [row] = await this.prisma.$queryRaw<(Totals & { occupied: boolean })[]>`
      WITH sources AS (
        SELECT "sourceServerKey" AS key, SUM("committedBytes") AS committed, SUM("temporaryBytes") AS temporary,
          SUM("reservedBytes") AS reserved, MAX("allowanceMiB") FILTER (WHERE NOT unlinked) AS allowance,
          BOOL_OR("pendingWrite" IS NOT NULL AND "reservedBytes" = 0 OR "committedBytes" < 0 OR "temporaryBytes" < 0 OR "reservedBytes" < 0) AS uncertain
        FROM "Backup" WHERE direction = 'incoming' GROUP BY "sourceServerKey"
      )
      SELECT COALESCE(SUM(committed) FILTER (WHERE key = ${key}),0) AS "committedBytes",
        COALESCE(SUM(temporary) FILTER (WHERE key = ${key}),0) AS "temporaryBytes",
        COALESCE(SUM(reserved) FILTER (WHERE key = ${key}),0) AS "reservedBytes",
        MAX(allowance) FILTER (WHERE key = ${key}) AS "allowanceMiB",
        COALESCE(BOOL_OR(uncertain) FILTER (WHERE key = ${key}),false) AS uncertain,
        COALESCE(BOOL_OR(committed + temporary + reserved > 0),false) AS occupied,
        COALESCE(SUM(GREATEST(0,allowance::float8 * 1048576 - committed - temporary)) FILTER (WHERE key <> ${key}),0) AS "otherCommitmentsBytes"
      FROM sources`;
    return row;
  }

  private decide<T>(run: () => Promise<T>) {
    return this.decisions.run(AbortSignal.timeout(120_000), run);
  }

  async update(reserveMiB: number) {
    return this.decide(async () => {
      const finished = this.finished;
      const totals = await this.totals('');
      await this.refresh(totals);
      if (
        reserveMiB > this.reserveMiB &&
        totals.otherCommitmentsBytes &&
        this.usable(totals, reserveMiB, this.admitted - finished) < 0
      )
        throw Err.Conflict('api.backup.overcommitted');
      await this.prisma.instanceSettings.update({ where: { id: 1 }, data: { backupReserveMiB: reserveMiB } });
      this.reserveMiB = reserveMiB;
      return this.read(totals.otherCommitmentsBytes);
    });
  }

  private read(commitments = 0): BackupSpaceResponse {
    const availableBytes = this.available;
    const status =
      availableBytes === null
        ? 'unavailable'
        : availableBytes < this.reserveMiB * MiB + requestBudget + commitments
          ? 'low'
          : 'ok';
    return { reserveMiB: this.reserveMiB, availableBytes, status };
  }

  async refresh(totals?: Totals & { occupied: boolean }) {
    const volume = totals ?? (await this.totals(''));
    const reading = await availableBytes();
    this.available = reading?.fallback && volume.occupied ? null : (reading?.free ?? null);
    return this.read(volume.otherCommitmentsBytes);
  }

  private usable(totals: Totals, reserve = this.reserveMiB, inFlight = this.admitted - this.finished) {
    return (this.available ?? 0) - reserve * MiB - (inFlight + 1) * requestBudget - totals.otherCommitmentsBytes;
  }

  private describe(totals: Totals): BackupAllowance {
    const { committedBytes, temporaryBytes, reservedBytes, otherCommitmentsBytes, allowanceMiB } = totals;
    const used = committedBytes + temporaryBytes + reservedBytes;
    const uncertain =
      totals.uncertain || !isNonNegativeSafeInteger(used) || !isNonNegativeSafeInteger(otherCommitmentsBytes);
    const usableBytes = this.available === null || uncertain ? null : Math.max(0, this.usable(totals));
    const remainingBytes =
      usableBytes === null || allowanceMiB === null
        ? usableBytes
        : Math.max(0, Math.min(usableBytes, allowanceMiB * MiB - used));
    return {
      ...this.read(otherCommitmentsBytes),
      committedBytes,
      temporaryBytes,
      reservedBytes,
      otherCommitmentsBytes,
      allowanceMiB,
      usableBytes,
      remainingBytes,
      uncertain,
    };
  }

  // Backups already has the rows. No filesystem reads or per-card queries.
  summaries(backups: Backup[]) {
    const sources = new Map<string, Totals>();
    for (const b of backups) {
      if (b.direction !== 'incoming') continue;
      const row = sources.get(b.sourceServerKey) ?? {
        committedBytes: 0,
        temporaryBytes: 0,
        reservedBytes: 0,
        otherCommitmentsBytes: 0,
        allowanceMiB: null,
        uncertain: false,
      };
      row.committedBytes += b.committedBytes;
      row.temporaryBytes += b.temporaryBytes;
      row.reservedBytes += b.reservedBytes;
      row.uncertain ||=
        Boolean(b.pendingWrite && !b.reservedBytes) ||
        Math.min(b.committedBytes, b.temporaryBytes, b.reservedBytes) < 0;
      if (!b.unlinked) row.allowanceMiB = b.allowanceMiB;
      sources.set(b.sourceServerKey, row);
    }
    const promise = (row: Totals) =>
      Math.max(0, (row.allowanceMiB ?? 0) * MiB - row.committedBytes - row.temporaryBytes);
    let total = 0;
    for (const row of sources.values()) total += promise(row);
    for (const row of sources.values()) row.otherCommitmentsBytes = total - promise(row);
    return (backup: Backup) => this.describe(sources.get(backup.sourceServerKey)!);
  }

  async preview(key: string) {
    const totals = await this.totals(key);
    const previous = await this.prisma.backup.findFirst({
      where: { direction: 'incoming', sourceServerKey: key },
      orderBy: { createdAt: 'desc' },
      select: { allowanceMiB: true },
    });
    totals.allowanceMiB = previous?.allowanceMiB ?? null;
    await this.refresh(totals);
    return this.describe(totals);
  }

  approve<T>(key: string, allowanceMiB: number | null | undefined, save: (limit: number | null) => Promise<T>) {
    return this.decide(async () => {
      const finished = this.finished;
      const space = await this.preview(key);
      if (space.availableBytes === null) throw Err.ServiceUnavailable('api.backup.spaceUnavailable');
      if (space.uncertain) throw Err.Conflict('api.backup.accounting');
      if (allowanceMiB === undefined) allowanceMiB = space.allowanceMiB;
      const promise = (allowanceMiB ?? 0) * MiB - space.committedBytes - space.temporaryBytes;
      if (promise > 0 && promise > this.usable(space, this.reserveMiB, this.admitted - finished))
        throw Err.Conflict('api.backup.overcommitted');
      return save(allowanceMiB);
    });
  }

  async acquire(backup: Backup): Promise<SpaceLease> {
    // Include operations that finished while statfs was pending. Serialize
    // the decision with policy changes, releasing the queue before any writes.
    const finished = this.finished;
    const reading = await availableBytes(backup.committedBytes || backup.temporaryBytes ? backup.id : undefined);
    return this.decide(async () => {
      const totals = await this.totals(backup.sourceServerKey);
      this.available = reading?.fallback && totals.occupied ? null : (reading?.free ?? null);
      if (this.available === null) throw new BackupPeerError('api.backup.spaceUnavailable');
      if (this.describe(totals).uncertain || totals.reservedBytes) throw accountingError();
      const free = this.usable(totals, this.reserveMiB, this.admitted - finished);
      if (free < 0) throw new BackupPeerError('api.backup.lowSpace', -free);
      const left =
        totals.allowanceMiB !== null
          ? totals.allowanceMiB * MiB - totals.committedBytes - totals.temporaryBytes
          : Infinity;
      if (left < entryBytes) throw new BackupPeerError('api.backup.allowance', entryBytes - left);
      this.admitted++;
      let spent = 0;
      return {
        check: (bytes, spend) => {
          bytes += spent;
          if (!isNonNegativeSafeInteger(bytes)) throw accountingError();
          if (bytes > left) throw new BackupPeerError('api.backup.allowance', bytes - left);
          if (bytes > (spend ? free + requestBudget : free))
            throw new BackupPeerError('api.backup.lowSpace', bytes - free);
          if (spend) spent = bytes;
        },
        [Symbol.dispose]: () => this.finished++,
      };
    });
  }
}
