import { PrismaPg } from '@prisma/adapter-pg';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaClient } from './generated/client.ts';

const connectionString = process.env.DATABASE_URL;
if (process.env.NODE_ENV === 'production') throw new Error('Development seeding is disabled in production');
if (!connectionString?.trim()) throw new Error('DATABASE_URL is required to seed the development database');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const shelfId = 'testcom';
const email = 't@t.com';

try {
  await prisma.$transaction(async (tx) => {
    const claim = await tx.instanceSettings.updateMany({
      where: { id: 1, state: 'unconfigured' },
      data: { state: 'configured', serverName: 'Stowfinch' },
    });
    if (!claim.count || (await tx.user.count()) || (await tx.shelf.count())) {
      throw new Error('Seed only a fresh, empty development database');
    }
    await tx.user.create({
      data: {
        id: 'cmac7w7z90000filipseeduser0',
        email,
        password: '$2b$10$aRzulguMjlMOTKqGbBbHZuqW/ryrFbUfcnn0tC0OauV.7.Noja7I6',
        name: 'Test User',
        color: '#7c3aed',
        role: 'owner',
        ownerOf: { create: { id: shelfId, name: 'Personal', personal: true } },
      },
    });
    for (const root of [process.env.FILES_PATH, process.env.STORAGE_PATH]) {
      if (root) await mkdir(join(root, shelfId), { recursive: true });
    }
  });

  console.log(`Seeded dev user ${email} with personal shelf ${shelfId}.`);
} finally {
  await prisma.$disconnect();
}
