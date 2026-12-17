import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  BackupDirection,
  readApiMessage,
  sanitizeServerKey,
  type ApiMessageKey,
  type BackupResponse,
  type BackupStatsResponse,
  type CreateBackupRequest,
  type Prisma,
  type TokenPayload,
  type UpdateBackupRequest,
} from '@repo/shared/server';
import { CronExpressionParser } from 'cron-parser';
import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { NOTE_SNAPSHOT_SELECT } from './notes.service';
import { NotificationsService } from './notifications.service';
import { PrismaService } from '@/common/prisma.service';
import { Err, requireText } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { resolveStorageNamespacePath } from '@/common/group-path';

type MediaKey = 'photos' | 'files' | 'notes';

type MediaStats = { count: number; sizeBytes: number };

type BackupPlan = {
  key: MediaKey;
  sourcePath: string;
  targetPath: string;
  stats: MediaStats;
  excludePatterns?: string[];
};

const BACKUP_SELECT = {
  id: true,
  pairId: true,
  pairSecret: true,
  direction: true,
  active: true,
  schedule: true,
  copyPhotos: true,
  copyFiles: true,
  copyNotes: true,
  sourceServerLabel: true,
  sourceServerBaseUrl: true,
  sourceServerKey: true,
  destinationServerLabel: true,
  destinationServerBaseUrl: true,
  destinationServerKey: true,
  destinationPath: true,
  remoteConfigId: true,
  runCount: true,
  running: true,
  lastRunAt: true,
  lastStartedAt: true,
  lastFinishedAt: true,
  lastSuccessAt: true,
  lastError: true,
  nextRunAt: true,
  lastStats: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BackupSelect;

type BackupRecord = Prisma.BackupGetPayload<{
  select: typeof BACKUP_SELECT;
}>;

const SCHEDULER_INTERVAL_MS = 30_000;
const EMPTY_STATS: MediaStats = { count: 0, sizeBytes: 0 };

@Injectable()
export class BackupsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupsService.name);
  private scheduleTimer?: NodeJS.Timeout;
  private scheduleTickRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService
  ) {}

  onModuleInit() {
    this.scheduleTimer = setInterval(() => {
      void this.runDueBackups();
    }, SCHEDULER_INTERVAL_MS);

    void this.runDueBackups();
  }

  onModuleDestroy() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
    }
  }

  async findAll(user: TokenPayload): Promise<BackupResponse[]> {
    this.assertAdmin(user);

    const backups = await this.prisma.backup.findMany({
      select: BACKUP_SELECT,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });

    const hydrated = await Promise.all(backups.map((backup) => this.refreshIfIncoming(backup)));

    return hydrated
      .sort(
        (left, right) =>
          Number(right.direction === BackupDirection.outgoing) - Number(left.direction === BackupDirection.outgoing) ||
          right.updatedAt.getTime() - left.updatedAt.getTime()
      )
      .map((backup) => this.toBackupResponse(backup));
  }

  createIncoming(dto: CreateBackupRequest, user: TokenPayload) {
    return this.create(BackupDirection.incoming, dto, user);
  }

  createOutgoing(dto: CreateBackupRequest, user: TokenPayload) {
    return this.create(BackupDirection.outgoing, dto, user);
  }

  private async create(
    direction: BackupDirection,
    dto: CreateBackupRequest,
    user: TokenPayload
  ): Promise<BackupResponse> {
    this.assertAdmin(user);

    const config = await this.prepareConfig(direction, dto);

    const created = await this.prisma.backup.create({
      data: {
        ...config,
        pairId: dto.pairId?.trim() || crypto.randomUUID(),
        direction,
        createdById: user.sub,
      },
      select: BACKUP_SELECT,
    });

    return this.toBackupResponse(await this.refreshIfIncoming(created));
  }

  async update(id: string, dto: UpdateBackupRequest, user: TokenPayload): Promise<BackupResponse> {
    this.assertAdmin(user);

    const backup = await this.getBackupOrThrow(id);
    const updated = await this.prisma.backup.update({
      where: { id },
      data: await this.prepareConfig(backup.direction, dto, backup),
      select: BACKUP_SELECT,
    });

    return this.toBackupResponse(await this.refreshIfIncoming(updated));
  }

  async remove(id: string, user: TokenPayload): Promise<BackupResponse> {
    this.assertAdmin(user);

    const backup = await this.getBackupOrThrow(id);
    const deleted = await this.prisma.backup.delete({
      where: { id },
      select: BACKUP_SELECT,
    });

    if (backup.direction === BackupDirection.incoming && backup.destinationPath) {
      fs.rmSync(backup.destinationPath, { recursive: true, force: true });
    }

    return this.toBackupResponse(deleted);
  }

  async trigger(id: string, user: TokenPayload): Promise<BackupResponse> {
    this.assertAdmin(user);

    const backup = await this.getBackupOrThrow(id);
    if (backup.direction !== BackupDirection.outgoing) {
      throw Err.BadRequest('api.backupsOutgoingTriggerOnly');
    }

    const updated = await this.executeBackupById(id);
    if (!updated) {
      throw Err.Conflict('api.backupsAlreadyRunning');
    }

    return this.toBackupResponse(updated);
  }

  private assertAdmin(user: TokenPayload) {
    if (user.role !== 'admin') {
      throw Err.Unauthorized('api.backupsManageUnauthorized');
    }
  }

  private async runDueBackups() {
    if (this.scheduleTickRunning) {
      return;
    }

    this.scheduleTickRunning = true;

    try {
      const dueBackups = await this.prisma.backup.findMany({
        where: {
          direction: BackupDirection.outgoing,
          active: true,
          running: false,
          nextRunAt: { lte: new Date() },
        },
        select: { id: true },
        orderBy: [{ nextRunAt: 'asc' }, { updatedAt: 'asc' }],
      });

      for (const backup of dueBackups) {
        try {
          await this.executeBackupById(backup.id);
        } catch (error) {
          this.logger.error(`Scheduled backup ${backup.id} failed`, error instanceof Error ? error.stack : undefined);
        }
      }
    } finally {
      this.scheduleTickRunning = false;
    }
  }

  private async executeBackupById(id: string): Promise<BackupRecord | null> {
    const startedAt = new Date();
    const claimed = await this.prisma.backup.updateMany({
      where: {
        id,
        direction: BackupDirection.outgoing,
        running: false,
      },
      data: {
        running: true,
        lastRunAt: startedAt,
        lastStartedAt: startedAt,
        lastError: null,
      },
    });

    if (claimed.count === 0) return null;

    const backup = await this.getBackupOrThrow(id);
    if (!backup.destinationPath) {
      await this.failBackupRun(backup, startedAt, 'api.backupsDestinationPathMissing');
      throw Err.BadRequest('api.backupsDestinationPathMissing');
    }

    try {
      const plans = await this.buildBackupPlans(backup);

      for (const plan of plans) {
        await this.runRsync(plan.sourcePath, backup.destinationServerBaseUrl, plan.targetPath, plan.excludePatterns);
      }

      const finishedAt = new Date();
      const stats = this.buildStats(Object.fromEntries(plans.map((plan) => [plan.key, plan.stats])));

      const updated = await this.prisma.backup.update({
        where: { id },
        data: {
          runCount: { increment: 1 },
          running: false,
          lastFinishedAt: finishedAt,
          lastSuccessAt: finishedAt,
          nextRunAt: backup.active ? this.tryComputeNextRun(backup.schedule, finishedAt) : null,
          lastError: null,
          lastStats: stats,
        },
        select: BACKUP_SELECT,
      });
      await this.notifyAdmins(backup, startedAt, finishedAt, { count: stats.totalCount });
      return updated;
    } catch (error) {
      const message = error instanceof HttpException ? readApiMessage(error.getResponse())?.message : undefined;
      await this.failBackupRun(backup, startedAt, message ?? 'api.backupsRsyncFailed');
      throw error;
    }
  }

  private async failBackupRun(backup: BackupRecord, startedAt: Date, message: ApiMessageKey) {
    const finishedAt = new Date();

    await this.prisma.backup.update({
      where: { id: backup.id },
      data: {
        running: false,
        lastRunAt: startedAt,
        lastStartedAt: startedAt,
        lastFinishedAt: finishedAt,
        nextRunAt: backup.active ? this.tryComputeNextRun(backup.schedule, finishedAt) : null,
        lastError: message,
      },
    });
    await this.notifyAdmins(backup, startedAt, finishedAt, { error: message });
  }

  private async notifyAdmins(
    backup: BackupRecord,
    startedAt: Date,
    finishedAt: Date,
    result: { count: number } | { error: ApiMessageKey }
  ) {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: 'admin', disabledAt: null, deletedAt: null },
        select: { id: true },
      });
      const key = `${backup.id}:${startedAt.getTime()}`;
      await Promise.all(
        admins.map(({ id }) =>
          this.notifications.record(id, key, {
            kind: 'backup',
            destination: backup.destinationServerLabel.slice(0, 100),
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            ...result,
          })
        )
      );
    } catch {
      this.logger.warn('Could not save backup notification');
    }
  }

  private async buildBackupPlans(backup: BackupRecord): Promise<BackupPlan[]> {
    const plans: BackupPlan[] = [];

    const addDirectory = (key: 'photos' | 'files', root: string, excludePatterns: string[]) => {
      const sourcePath = this.ensureDirectory(root);
      plans.push({
        key,
        sourcePath,
        targetPath: path.join(backup.destinationPath!, key),
        stats: this.collectDirectoryStats(sourcePath, excludePatterns),
        excludePatterns,
      });
    };
    if (backup.copyPhotos) addDirectory('photos', environment.storagePath, ['_backups']);
    if (backup.copyFiles) addDirectory('files', environment.filesPath, ['_uploads', '_trash']);

    if (backup.copyNotes) {
      const snapshot = await this.prepareNotesSnapshot(backup.pairId);
      plans.push({
        key: 'notes',
        sourcePath: snapshot.rootPath,
        targetPath: path.join(backup.destinationPath!, 'notes'),
        stats: { count: snapshot.count, sizeBytes: snapshot.sizeBytes },
      });
    }

    if (plans.length === 0) {
      throw Err.BadRequest('api.backupsSelectMediaType');
    }

    return plans;
  }

  private async prepareNotesSnapshot(pairId: string) {
    const notes = await this.prisma.note.findMany({
      where: { deletedAt: null },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: NOTE_SNAPSHOT_SELECT,
    });

    const rootPath = path.join(environment.appDataPath, 'backup-staging', pairId, 'notes');
    const dataPath = path.join(rootPath, 'data');
    fs.rmSync(rootPath, { recursive: true, force: true });
    fs.mkdirSync(dataPath, { recursive: true });

    for (const note of notes) {
      const notePath = path.join(dataPath, `${note.id}.json`);
      fs.writeFileSync(notePath, JSON.stringify(note, null, 2));
    }

    const manifest = { exportedAt: new Date().toISOString(), noteCount: notes.length };
    fs.writeFileSync(path.join(rootPath, 'manifest.json'), JSON.stringify(manifest, null, 2));

    return {
      rootPath,
      count: notes.length,
      sizeBytes: this.collectDirectoryStats(rootPath).sizeBytes,
    };
  }

  private async runRsync(
    sourcePath: string,
    destinationBaseUrl: string,
    targetPath: string,
    excludePatterns: string[] = []
  ) {
    const args = ['-a', '--delete'];

    for (const pattern of excludePatterns) {
      args.push('--exclude', pattern);
    }

    const sshPort = environment.backupRsyncSshPort;
    if (sshPort) {
      args.push('-e', `ssh -p ${sshPort}`);
    }

    args.push(this.toRsyncDir(sourcePath));
    args.push(this.buildRemoteTarget(destinationBaseUrl, targetPath));

    await new Promise<void>((resolve, reject) => {
      const child = spawn(environment.rsyncBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });

      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          reject(Err.BadRequest('api.backupsRsyncMissing'));
          return;
        }

        reject(error);
      });

      child.on('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(Err.BadRequest('api.backupsRsyncFailed'));
      });
    });
  }

  private buildRemoteTarget(destinationBaseUrl: string, targetPath: string) {
    const destination = new URL(this.normalizeUrl(destinationBaseUrl));
    const sshUser = environment.backupRsyncSshUser;
    const host = sshUser ? `${sshUser}@${destination.hostname}` : destination.hostname;
    return `${host}:${this.toRsyncDir(targetPath)}`;
  }

  private async refreshIncomingStats(backup: BackupRecord) {
    const stats = this.collectIncomingStats(backup.destinationPath);
    const currentStats = this.parseStats(backup.lastStats);

    if (JSON.stringify(currentStats) === JSON.stringify(stats)) {
      return backup;
    }

    return this.prisma.backup.update({
      where: { id: backup.id },
      data: { lastStats: stats },
      select: BACKUP_SELECT,
    });
  }

  private collectIncomingStats(destinationPath?: string | null) {
    if (!destinationPath) {
      return this.buildStats();
    }

    const notesPath = path.join(destinationPath, 'notes');

    return this.buildStats({
      photos: this.collectDirectoryStats(path.join(destinationPath, 'photos')),
      files: this.collectDirectoryStats(path.join(destinationPath, 'files')),
      notes: {
        count: this.collectDirectoryStats(path.join(notesPath, 'data')).count,
        sizeBytes: this.collectDirectoryStats(notesPath).sizeBytes,
      },
    });
  }

  private collectDirectoryStats(dirPath: string, excludedTopLevelEntries: string[] = []): MediaStats {
    if (!fs.existsSync(dirPath)) return { ...EMPTY_STATS };

    let count = 0;
    let sizeBytes = 0;

    const walk = (currentPath: string, depth: number) => {
      for (const entry of fs.readdirSync(currentPath, { withFileTypes: true })) {
        if (depth === 0 && excludedTopLevelEntries.includes(entry.name)) {
          continue;
        }

        const fullPath = path.join(currentPath, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath, depth + 1);
          continue;
        }

        const stats = fs.statSync(fullPath);
        count += 1;
        sizeBytes += stats.size;
      }
    };

    walk(dirPath, 0);

    return { count, sizeBytes };
  }

  private resolveDestinationPath(direction: BackupDirection, sourceServerKey: string, destinationPath: string | null) {
    if (direction === BackupDirection.incoming) {
      return this.ensureIncomingDestinationPath(sourceServerKey);
    }

    if (!destinationPath) {
      throw Err.BadRequest('api.backupsDestinationPathRequired');
    }

    return destinationPath;
  }

  private refreshIfIncoming(backup: BackupRecord) {
    return backup.direction === BackupDirection.incoming ? this.refreshIncomingStats(backup) : backup;
  }

  private async prepareConfig(direction: BackupDirection, dto: UpdateBackupRequest, backup?: BackupRecord) {
    const schedule = this.normalizeSchedule(dto.schedule ?? backup?.schedule);
    const media = backup
      ? this.normalizeMediaSelection(
          dto.copyPhotos ?? backup.copyPhotos,
          dto.copyFiles ?? backup.copyFiles,
          dto.copyNotes ?? backup.copyNotes
        )
      : this.normalizeMediaSelection(dto.copyPhotos, dto.copyFiles, dto.copyNotes);
    const sourceServerBaseUrl = this.normalizeUrl(dto.sourceServerBaseUrl ?? backup?.sourceServerBaseUrl);
    const destinationServerBaseUrl = this.normalizeUrl(
      dto.destinationServerBaseUrl ?? backup?.destinationServerBaseUrl
    );
    const sourceServerKey = this.normalizeServerKey(dto.sourceServerKey ?? backup?.sourceServerKey);
    const destinationServerKey = this.normalizeServerKey(dto.destinationServerKey ?? backup?.destinationServerKey);
    if (sourceServerBaseUrl === destinationServerBaseUrl || sourceServerKey === destinationServerKey) {
      throw Err.BadRequest('api.backupsServersMustDiffer');
    }

    const fields = backup
      ? {
          pairSecret: dto.pairSecret?.trim() || backup.pairSecret,
          sourceServerLabel: dto.sourceServerLabel?.trim() || backup.sourceServerLabel,
          destinationServerLabel: dto.destinationServerLabel?.trim() || backup.destinationServerLabel,
          destinationPath: dto.destinationPath === undefined ? backup.destinationPath : dto.destinationPath.trim(),
          remoteConfigId: dto.remoteConfigId === undefined ? backup.remoteConfigId : dto.remoteConfigId.trim() || null,
        }
      : {
          pairSecret: requireText(dto.pairSecret, 'api.backupsPairSecretRequired'),
          sourceServerLabel: requireText(dto.sourceServerLabel, 'api.backupsSourceLabelRequired'),
          destinationServerLabel: requireText(dto.destinationServerLabel, 'api.backupsDestinationLabelRequired'),
          destinationPath: dto.destinationPath?.trim() || null,
          remoteConfigId: dto.remoteConfigId?.trim() || null,
        };

    await this.assertPairAvailable(direction, sourceServerKey, destinationServerKey, backup?.id);
    const active = dto.active ?? backup?.active ?? true;
    return {
      schedule,
      active,
      ...media,
      sourceServerBaseUrl,
      sourceServerKey,
      destinationServerBaseUrl,
      destinationServerKey,
      ...fields,
      destinationPath: this.resolveDestinationPath(direction, sourceServerKey, fields.destinationPath),
      nextRunAt: active ? this.computeNextRun(schedule) : null,
    };
  }

  private normalizeSchedule(schedule?: string) {
    const normalized = requireText(schedule, 'api.backupsInvalidSchedule');

    try {
      CronExpressionParser.parse(normalized);
    } catch {
      throw Err.BadRequest('api.backupsInvalidSchedule');
    }

    return normalized;
  }

  private normalizeMediaSelection(copyPhotos = false, copyFiles = false, copyNotes = false) {
    if (!copyPhotos && !copyFiles && !copyNotes) {
      throw Err.BadRequest('api.backupsSelectMediaType');
    }

    return { copyPhotos, copyFiles, copyNotes };
  }

  private normalizeUrl(value?: string) {
    const normalized = requireText(value, 'api.backupsInvalidServerUrl');

    try {
      const url = new URL(normalized);
      url.pathname = url.pathname.replace(/\/+$/, '') || '/';
      return url.toString().replace(/\/$/, '');
    } catch {
      throw Err.BadRequest('api.backupsInvalidServerUrl');
    }
  }

  private normalizeServerKey(value?: string) {
    const normalized = sanitizeServerKey(requireText(value, 'api.backupsServerKeyRequired'));

    if (!normalized) {
      throw Err.BadRequest('api.backupsServerKeyRequired');
    }

    return normalized;
  }

  private async assertPairAvailable(
    direction: BackupDirection,
    sourceServerKey: string,
    destinationServerKey: string,
    ignoreId?: string
  ) {
    const existing = await this.prisma.backup.findFirst({
      where: {
        direction,
        sourceServerKey,
        destinationServerKey,
        ...(ignoreId ? { NOT: { id: ignoreId } } : {}),
      },
      select: { id: true },
    });

    if (existing) {
      throw Err.Conflict('api.backupsDuplicatePair');
    }
  }

  private ensureIncomingDestinationPath(sourceServerKey: string) {
    const rootPath = resolveStorageNamespacePath('_backups', sourceServerKey);
    this.ensureDirectory(path.join(rootPath, 'photos'));
    this.ensureDirectory(path.join(rootPath, 'files'));
    this.ensureDirectory(path.join(rootPath, 'notes', 'data'));
    return rootPath;
  }

  private ensureDirectory(dirPath: string) {
    fs.mkdirSync(dirPath, { recursive: true });
    return dirPath;
  }

  private computeNextRun(schedule: string, currentDate = new Date()) {
    try {
      return CronExpressionParser.parse(schedule, { currentDate }).next().toDate();
    } catch {
      throw Err.BadRequest('api.backupsInvalidSchedule');
    }
  }

  private tryComputeNextRun(schedule: string, currentDate = new Date()) {
    try {
      return this.computeNextRun(schedule, currentDate);
    } catch {
      this.logger.warn(`Unable to compute next run for schedule "${schedule}"`);
      return null;
    }
  }

  private async getBackupOrThrow(id: string) {
    const backup = await this.prisma.backup.findUnique({
      where: { id },
      select: BACKUP_SELECT,
    });

    if (!backup) {
      throw Err.NotFound('api.backupsErrorNotFound');
    }

    return backup;
  }

  private buildStats({
    photos = EMPTY_STATS,
    files = EMPTY_STATS,
    notes = EMPTY_STATS,
  }: Partial<Record<MediaKey, MediaStats>> = {}) {
    return {
      photos,
      files,
      notes,
      totalCount: photos.count + files.count + notes.count,
      totalSizeBytes: photos.sizeBytes + files.sizeBytes + notes.sizeBytes,
    };
  }

  private parseStats(value: Prisma.JsonValue | null): BackupStatsResponse | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }

    const stats = value;
    const parseMedia = (mediaKey: MediaKey): MediaStats | null => {
      const media = stats[mediaKey];
      if (!media || typeof media !== 'object' || Array.isArray(media)) {
        return null;
      }

      const { count, sizeBytes } = media;
      if (typeof count !== 'number' || typeof sizeBytes !== 'number') {
        return null;
      }

      return { count, sizeBytes };
    };

    const photos = parseMedia('photos');
    const files = parseMedia('files');
    const notes = parseMedia('notes');
    const { totalCount, totalSizeBytes } = stats;

    if (!photos || !files || !notes || typeof totalCount !== 'number' || typeof totalSizeBytes !== 'number') {
      return null;
    }

    return { photos, files, notes, totalCount, totalSizeBytes };
  }

  private toBackupResponse({ pairSecret: _pairSecret, lastStats, ...backup }: BackupRecord): BackupResponse {
    const lastError = backup.lastError ? (readApiMessage(backup.lastError)?.message ?? 'api.backupsRsyncFailed') : null;
    return { ...backup, lastError, stats: this.parseStats(lastStats) };
  }

  private toRsyncDir(dirPath: string) {
    return dirPath.replace(/\\/g, '/').replace(/\/?$/, '/');
  }
}
