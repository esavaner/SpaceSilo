import { Injectable } from '@nestjs/common';
import { transferChunkSize, type BackupSpaceResponse } from '@repo/shared/common';
import fs from 'node:fs/promises';
import { BackupSpaceError } from '../common/backup-peer';
import { environment } from '../common/env.validation';
import { PrismaService } from '../common/prisma.service';
import { resolveStorageNamespacePath } from '../common/shelf-path';
import { ignoreMissing } from '../common/utils';

const MiB = 1024 * 1024;
// One peer request can append a chunk or build a page of up to 128 entries.
// Leave headroom for manifests, block rounding and directory allocations.
const requestBudget = transferChunkSize + 2 * MiB;

async function availableBytes() {
  try {
    const root = resolveStorageNamespacePath('_backups');
    const stats =
      (await fs.statfs(root, { bigint: true }).catch(ignoreMissing)) ??
      (await fs.statfs(environment.storagePath, { bigint: true }));
    const blockSize = stats.frsize || stats.bsize;
    if (blockSize <= 0n || stats.bavail < 0n) return null;
    return Math.min(Number.MAX_SAFE_INTEGER, Number(stats.bavail * blockSize));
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

  constructor(private readonly prisma: PrismaService) {}

  async initialize() {
    const settings = await this.prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });
    this.reserveMiB = settings.backupReserveMiB;
  }

  async update(reserveMiB: number) {
    await this.prisma.instanceSettings.update({ where: { id: 1 }, data: { backupReserveMiB: reserveMiB } });
    this.reserveMiB = reserveMiB;
    return this.refresh();
  }

  read(): BackupSpaceResponse {
    const availableBytes = this.available;
    const status =
      availableBytes === null ? 'unavailable' : availableBytes < this.reserveMiB * MiB + requestBudget ? 'low' : 'ok';
    return { reserveMiB: this.reserveMiB, availableBytes, status };
  }

  async refresh() {
    this.available = await availableBytes();
    return this.read();
  }

  async acquire() {
    // Include every request in flight when statfs started, even if it finished
    // while the read was outstanding. Admit synchronously after the last await.
    const finished = this.finished;
    const available = await availableBytes();
    this.available = available;
    if (available === null) throw new BackupSpaceError('api.backup.spaceUnavailable');
    const needed = (this.admitted - finished + 1) * requestBudget;
    if (available < this.reserveMiB * MiB + needed) throw new BackupSpaceError('api.backup.lowSpace');
    this.admitted++;
    return { [Symbol.dispose]: () => this.finished++ };
  }
}
