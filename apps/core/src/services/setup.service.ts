import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type SetupRequest, type AuthResponse, type InstanceSetupState } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { Err } from '@/common/api-message';
import { resolveGroupPath, resolveStorageGroupPath } from '@/common/group-path';
import { PrismaService } from '@/common/prisma.service';
import { AuthService } from './auth.service';
import { SettingsService } from './settings.service';
import { UsersService } from './users.service';

@Injectable()
export class SetupService implements OnModuleInit {
  private state?: InstanceSetupState;

  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService
  ) {}

  async onModuleInit() {
    const settings = await this.prisma.instanceSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      throw new Error('Instance settings are missing; refusing to expose first-run setup');
    }
    this.state = settings.state;
  }

  get currentState(): InstanceSetupState {
    if (!this.state) {
      throw new Error('Instance setup state has not been initialized');
    }
    return this.state;
  }

  assertAuthenticationAllowed() {
    if (this.currentState === 'configured') return;
    throw Err.Conflict('setup.required');
  }

  async complete(dto: SetupRequest, deviceLabel?: string): Promise<AuthResponse> {
    if (this.currentState !== 'unconfigured') {
      throw Err.Conflict('setup.alreadyConfigured');
    }

    const groupId = `personal-${randomUUID()}`;
    const groupPath = resolveGroupPath(groupId);
    const storageGroupPath = resolveStorageGroupPath(groupId);
    const serverName = this.normalizeServerName(dto.serverName);
    const password = await this.usersService.hashPassword(dto.password);
    await Promise.all([mkdir(groupPath, { recursive: true }), mkdir(storageGroupPath, { recursive: true })]);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const claim = await tx.instanceSettings.updateMany({
          where: { id: 1, state: 'unconfigured' },
          data: {
            state: 'configured',
            serverName,
            setupCompletedAt: new Date(),
          },
        });
        if (claim.count !== 1) {
          throw Err.Conflict('setup.alreadyConfigured');
        }

        const { password: _password, ...user } = await tx.user.create({
          data: {
            email: dto.email,
            password,
            name: dto.name,
            role: 'owner',
          },
        });
        await tx.group.create({
          data: {
            id: groupId,
            name: 'Personal',
            ownerId: user.id,
            personal: true,
          },
        });
        return this.authService.createSession(user, deviceLabel, tx);
      });
      this.state = 'configured';
      this.settingsService.setServerName(serverName);
      return result;
    } catch (error) {
      await Promise.all([
        rm(groupPath, { recursive: true, force: true }),
        rm(storageGroupPath, { recursive: true, force: true }),
      ]);
      const persisted = await this.prisma.instanceSettings.findUnique({ where: { id: 1 } });
      if (persisted) this.state = persisted.state;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw Err.Conflict('api.auth.userAlreadyExists');
      }
      throw error;
    }
  }

  assertSameOrigin(origin: string | undefined, host: string | undefined) {
    if (!origin) return;
    try {
      if (host && new URL(origin).host.toLowerCase() === host.toLowerCase()) return;
    } catch {
      // Invalid Origin values are rejected below.
    }
    throw Err.Forbidden('setup.originNotAllowed');
  }

  private normalizeServerName(value: string): string {
    const serverName = value.trim();
    if (!serverName) throw Err.BadRequest('api.setup.serverNameRequired');
    return serverName;
  }
}
