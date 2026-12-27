import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { environment } from '@/common/env.validation';
import { PrismaService } from '@/common/prisma.service';
import { Auth } from '@/decorators/auth.decorator';

@Auth('public')
@Controller('health')
export class HealthController {
  private probe?: Promise<boolean>;

  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async readiness(@Res({ passthrough: true }) response: Response) {
    // Share work across public requests, including when a dependency stalls.
    this.probe ??= this.check().finally(() => {
      setTimeout(() => (this.probe = undefined), 1000).unref();
    });
    const ready = await Promise.race([this.probe, delay(3000, false, { ref: false })]);
    if (!ready) response.status(503);
    return { status: ready ? 'ok' : 'unavailable' };
  }

  private async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      for (const root of [environment.filesPath, environment.storagePath, environment.appDataPath]) {
        await using probe = await mkdtempDisposable(join(root, '_stowfinch-check-'));
        await writeFile(join(probe.path, 'probe'), '1');
      }
      return true;
    } catch {
      return false;
    }
  }
}
