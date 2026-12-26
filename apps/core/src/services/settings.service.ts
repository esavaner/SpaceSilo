import { Injectable, OnModuleInit } from '@nestjs/common';
import { SERVER_DISABLED_MESSAGE } from '@repo/shared/common';
import type {
  InstanceSettings,
  InstanceSetupState,
  Role,
  ServerStateResponse,
  SettingsResponse,
  UpdateServerStateRequest,
  UpdateSettingsRequest,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err, requireText } from '@/common/api-message';

@Injectable()
export class SettingsService implements OnModuleInit {
  private current!: SettingsResponse;
  private serverDisabled = false;
  setupState?: InstanceSetupState;
  thumbnailRevision = 0;
  previewRevision = 0;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    const row = await this.prisma.instanceSettings.findUnique({ where: { id: 1 } });
    if (!row) throw new Error('Instance settings are missing; refusing to expose first-run setup');
    this.setupState = row.state;
    this.serverDisabled = row.disabled;
    this.thumbnailRevision = row.thumbnailRevision;
    this.previewRevision = row.previewRevision;
    this.applySettings(row);
  }

  getMaxUploadSize(): number {
    return this.current.maxUploadSize;
  }

  assertUploadSize(size: number) {
    if (size > this.current.maxUploadSize) throw Err.FileTooLarge(this.current.maxUploadSize);
  }

  completeSetup(serverName: string) {
    this.current.serverName = serverName;
    this.setupState = 'configured';
  }

  getServerState(): ServerStateResponse {
    return { disabled: this.serverDisabled, serverName: this.current.serverName };
  }

  assertServerAvailable(role: Role): void {
    if (this.serverDisabled && role !== 'owner') {
      throw Err.ServiceUnavailable(SERVER_DISABLED_MESSAGE);
    }
  }

  async updateServerState(dto: UpdateServerStateRequest): Promise<ServerStateResponse> {
    const { disabled } = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: { disabled: dto.disabled },
      select: { disabled: true },
    });
    this.serverDisabled = disabled;
    return this.getServerState();
  }

  getSettings(): SettingsResponse {
    return this.current;
  }

  async updateSettings(dto: UpdateSettingsRequest): Promise<SettingsResponse> {
    const { maxUploadSize, serverName, previewsEnabled, thumbnailMaxSize, previewMaxSize } = dto;
    if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
      throw Err.BadRequest('api.settingsMaxUploadSizeInvalid');
    }
    const settings = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: {
        maxUploadSize: BigInt(maxUploadSize),
        serverName: requireText(serverName, 'api.settingsServerNameRequired'),
        previewsEnabled,
        thumbnailMaxSize,
        previewMaxSize,
      },
    });
    return this.applySettings(settings);
  }

  private applySettings(settings: InstanceSettings): SettingsResponse {
    const maxUploadSize = Number(settings.maxUploadSize);
    if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
      throw new Error('Instance settings contain an invalid max upload size');
    }
    const { serverName, previewsEnabled, thumbnailMaxSize, previewMaxSize } = settings;
    this.current = { maxUploadSize, serverName, previewsEnabled, thumbnailMaxSize, previewMaxSize };
    return this.current;
  }

  // Expo caches images by URI. Advance the relevant key once after the whole batch.
  async refreshCache(thumbnails: boolean) {
    const key = thumbnails ? 'thumbnailRevision' : 'previewRevision';
    const revisions = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: { [key]: { increment: 1 } },
      select: { thumbnailRevision: true, previewRevision: true },
    });
    this[key] = revisions[key];
  }
}
