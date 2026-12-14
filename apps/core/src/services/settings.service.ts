import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  SERVER_DISABLED_MESSAGE,
  type InstanceSettings,
  type Role,
  type ServerStateResponse,
  type SettingsResponse,
  type UpdateServerStateRequest,
  type UpdateSettingsRequest,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err, requireText } from '@/common/api-message';

const DEFAULT_MAX_UPLOAD_SIZE = 10737418240;

@Injectable()
export class SettingsService implements OnModuleInit {
  private maxUploadSize = DEFAULT_MAX_UPLOAD_SIZE;
  private serverName = 'SpaceSilo';
  private serverDisabled = false;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.getSettings();
  }

  getMaxUploadSize(): number {
    return this.maxUploadSize;
  }

  setServerName(value: string): void {
    this.serverName = requireText(value, 'api.settingsServerNameRequired');
  }

  getServerState(): ServerStateResponse {
    return { disabled: this.serverDisabled, serverName: this.serverName };
  }

  assertServerAvailable(role: Role): void {
    if (this.serverDisabled && role !== 'owner') {
      throw Err.ServiceUnavailable(SERVER_DISABLED_MESSAGE);
    }
  }

  async updateServerState(dto: UpdateServerStateRequest): Promise<ServerStateResponse> {
    const settings = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: { disabled: dto.disabled },
      select: { disabled: true, serverName: true },
    });
    this.serverDisabled = settings.disabled;
    this.serverName = settings.serverName;
    return this.getServerState();
  }

  async getSettings(): Promise<SettingsResponse> {
    const settings = await this.prisma.instanceSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      throw new Error('Instance settings are missing');
    }
    return this.applySettings(settings);
  }

  async updateSettings({ maxUploadSize, serverName }: UpdateSettingsRequest): Promise<SettingsResponse> {
    if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
      throw Err.BadRequest('api.settingsMaxUploadSizeInvalid');
    }
    const settings = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: {
        maxUploadSize: BigInt(maxUploadSize),
        serverName: serverName === undefined ? undefined : requireText(serverName, 'api.settingsServerNameRequired'),
      },
    });
    return this.applySettings(settings);
  }

  private applySettings(settings: InstanceSettings): SettingsResponse {
    const maxUploadSize = Number(settings.maxUploadSize);
    if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
      throw new Error('Instance settings contain an invalid max upload size');
    }
    this.maxUploadSize = maxUploadSize;
    this.serverName = settings.serverName;
    this.serverDisabled = settings.disabled;
    return { maxUploadSize, serverName: this.serverName };
  }
}
