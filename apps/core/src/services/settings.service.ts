import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import {
  SERVER_DISABLED_MESSAGE,
  type Role,
  type ServerStateResponse,
  type SettingsResponse,
  type UpdateServerStateRequest,
  type UpdateSettingsRequest,
} from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { Err } from '@/common/api-message';

export const DEFAULT_MAX_UPLOAD_SIZE = 10737418240;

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

  updateMaxUploadSize(value: number): void {
    this.maxUploadSize = this.assertSafeMaxUploadSize(value);
  }

  setServerName(value: string): void {
    this.serverName = this.assertServerName(value);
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
    const maxUploadSize = this.fromPrismaMaxUploadSize(settings.maxUploadSize);
    this.updateMaxUploadSize(maxUploadSize);
    this.serverName = settings.serverName;
    this.serverDisabled = settings.disabled;
    return { maxUploadSize, serverName: this.serverName };
  }

  async updateSettings(dto: UpdateSettingsRequest): Promise<SettingsResponse> {
    const maxUploadSize = this.assertSafeMaxUploadSize(dto.maxUploadSize);
    const serverName = dto.serverName === undefined ? undefined : this.assertServerName(dto.serverName);
    const settings = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: {
        maxUploadSize: BigInt(maxUploadSize),
        ...(serverName === undefined ? {} : { serverName }),
      },
    });
    const updated = this.fromPrismaMaxUploadSize(settings.maxUploadSize);
    this.updateMaxUploadSize(updated);
    this.serverName = settings.serverName;
    this.serverDisabled = settings.disabled;
    return { maxUploadSize: updated, serverName: this.serverName };
  }

  private assertSafeMaxUploadSize(value: number): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new BadRequestException('api.settings.maxUploadSizeInvalid');
    }
    return value;
  }

  private fromPrismaMaxUploadSize(value: bigint): number {
    const maxUploadSize = Number(value);
    if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
      throw new Error('Instance settings contain an invalid max upload size');
    }
    return maxUploadSize;
  }

  private assertServerName(value: string): string {
    const serverName = value.trim();
    if (!serverName) throw new BadRequestException('api.settings.serverNameRequired');
    return serverName;
  }
}
