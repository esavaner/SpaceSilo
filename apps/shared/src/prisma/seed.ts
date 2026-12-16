import { PrismaPg } from '@prisma/adapter-pg';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaClient } from './generated/client.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString?.trim()) throw new Error('DATABASE_URL is required to seed the development database');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const DEV_USER = {
  id: 'cmac7w7z90000filipseeduser0',
  email: 't@t.com',
  name: 'Test User',
  color: '#7c3aed',
  password: '123456',
  passwordHash: '$2b$10$aRzulguMjlMOTKqGbBbHZuqW/ryrFbUfcnn0tC0OauV.7.Noja7I6',
  groupId: 'testcom',
  groupName: 'Personal',
} as const;

async function main() {
  const user = await prisma.user.upsert({
    where: { email: DEV_USER.email },
    update: {
      password: DEV_USER.passwordHash,
      name: DEV_USER.name,
      color: DEV_USER.color,
      role: 'owner',
    },
    create: {
      id: DEV_USER.id,
      email: DEV_USER.email,
      password: DEV_USER.passwordHash,
      name: DEV_USER.name,
      color: DEV_USER.color,
      role: 'owner',
    },
  });

  await prisma.group.upsert({
    where: { id: DEV_USER.groupId },
    update: {
      ownerId: user.id,
      name: DEV_USER.groupName,
      personal: true,
    },
    create: {
      id: DEV_USER.groupId,
      ownerId: user.id,
      name: DEV_USER.groupName,
      personal: true,
    },
  });

  await Promise.all(
    [process.env.FILES_PATH, process.env.STORAGE_PATH]
      .filter((rootPath): rootPath is string => Boolean(rootPath))
      .map((rootPath) => mkdir(join(rootPath, DEV_USER.groupId), { recursive: true }))
  );

  await prisma.instanceSettings.upsert({
    where: { id: 1 },
    update: { state: 'configured', serverName: 'SpaceSilo', setupCompletedAt: new Date() },
    create: { id: 1, state: 'configured', serverName: 'SpaceSilo', setupCompletedAt: new Date() },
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
