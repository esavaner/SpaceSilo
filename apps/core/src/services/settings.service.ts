import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { type SettingsResponse, type UpdateSettingsRequest } from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';

export const DEFAULT_MAX_UPLOAD_SIZE = 10737418240;

@Injectable()
export class SettingsService implements OnModuleInit {
  private maxUploadSize = DEFAULT_MAX_UPLOAD_SIZE;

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

  async getSettings(): Promise<SettingsResponse> {
    const settings = await this.prisma.instanceSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      throw new Error('Instance settings are missing');
    }
    const maxUploadSize = this.fromPrismaMaxUploadSize(settings.maxUploadSize);
    this.updateMaxUploadSize(maxUploadSize);
    return { maxUploadSize };
  }

  async updateSettings(dto: UpdateSettingsRequest): Promise<SettingsResponse> {
    const maxUploadSize = this.assertSafeMaxUploadSize(dto.maxUploadSize);
    const settings = await this.prisma.instanceSettings.update({
      where: { id: 1 },
      data: { maxUploadSize: BigInt(maxUploadSize) },
    });
    const updated = this.fromPrismaMaxUploadSize(settings.maxUploadSize);
    this.updateMaxUploadSize(updated);
    return { maxUploadSize: updated };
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
}
