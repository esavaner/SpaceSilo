import { Injectable } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@repo/shared/server';
import { environment } from './env.validation';

// Group memberships expose profiles without credentials or account state.
export const USER_PROFILE_SELECT = {
  id: true,
  name: true,
  color: true,
  email: true,
  role: true,
  settings: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    super({ adapter: new PrismaPg({ connectionString: environment.databaseUrl }) });
  }
}
