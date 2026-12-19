import { PrismaPg } from '@prisma/adapter-pg';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaClient } from './generated/client.ts';

const connectionString = process.env.DATABASE_URL;
if (process.env.NODE_ENV === 'production') throw new Error('Development seeding is disabled in production');
if (!connectionString?.trim()) throw new Error('DATABASE_URL is required to seed the development database');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const DEV_USER = {
  id: 'cmac7w7z90000filipseeduser0',
  email: 't@t.com',
  name: 'Test User',
  color: '#7c3aed',
  passwordHash: '$2b$10$aRzulguMjlMOTKqGbBbHZuqW/ryrFbUfcnn0tC0OauV.7.Noja7I6',
  groupId: 'testcom',
  groupName: 'Personal',
} as const;

async function main() {
  await prisma.$transaction(async (tx) => {
    const claim = await tx.instanceSettings.updateMany({
      where: { id: 1, state: 'unconfigured' },
      data: { state: 'configured', serverName: 'SpaceSilo', setupCompletedAt: new Date() },
    });
    if (!claim.count || (await tx.user.count()) || (await tx.group.count())) {
      throw new Error('Seed only a fresh, empty development database');
    }
    await tx.user.create({
      data: {
        id: DEV_USER.id,
        email: DEV_USER.email,
        password: DEV_USER.passwordHash,
        name: DEV_USER.name,
        color: DEV_USER.color,
        role: 'owner',
      },
    });
    await tx.group.create({
      data: { id: DEV_USER.groupId, ownerId: DEV_USER.id, name: DEV_USER.groupName, personal: true },
    });
    await Promise.all(
      [process.env.FILES_PATH, process.env.STORAGE_PATH]
        .filter((rootPath): rootPath is string => Boolean(rootPath))
        .map((rootPath) => mkdir(join(rootPath, DEV_USER.groupId), { recursive: true }))
    );
  });

  console.log(`Seeded dev user ${DEV_USER.email} with personal group ${DEV_USER.groupId}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
