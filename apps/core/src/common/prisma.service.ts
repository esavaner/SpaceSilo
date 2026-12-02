import { Injectable } from '@nestjs/common';
import { adapter, PrismaClient } from '@repo/shared/server';

@Injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    super({ adapter });
  }
}
