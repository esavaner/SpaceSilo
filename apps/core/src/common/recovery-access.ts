import type { RecoveryReview } from '@repo/shared/common';
import type { Prisma, RecoveryJob, Shelf, ShelfMember, User } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { invalidCopy } from './api-message';
import { manifestLines } from './backup-manifest';
import { mediaFileVersion } from './media-assets';
import type { PrismaService } from './prisma.service';
import { checkPart, stagingDirectories } from './recovery-transfer';
import { assertValidShelfId } from './shelf-path';

type Profile = Pick<User, 'id' | 'name' | 'email' | 'color' | 'role'> & { disabled: boolean };
type LibraryShelf = Pick<Shelf, 'id' | 'name' | 'personal' | 'color' | 'ownerId'>;
type Grant = Pick<ShelfMember, 'userId' | 'shelfId' | 'access'>;

export type RecoveryMapping = {
  ownerId: string;
  personalId: string;
  users: [string, string][];
  shelves: [string, string][];
};

export function mapped(ids: Map<string, string>, source: string) {
  const id = ids.get(source);
  if (!id) throw invalidCopy();
  return id;
}

export async function verifiedMetadata(
  db: PrismaService,
  jobId: string,
  dir: string,
  key: 'manifest.ndjson' | 'recovery.ndjson'
) {
  const part = await db.recoveryPart.findUniqueOrThrow({ where: { jobId_key: { jobId, key } } });
  const path = join(dir, key);
  const stat = await lstat(path, { bigint: true });
  checkPart(stat, part);
  if (mediaFileVersion(stat) !== part.version) throw invalidCopy();
  return path;
}

// Transfer validated the exact sections and references. Only read the access
// rows here. Media, components and albums can be much larger than this plan.
export async function planRecovery(db: PrismaService, jobId: string) {
  using scopes = new DisposableStack();
  const { notes } = await stagingDirectories(db, jobId, scopes);
  const file = await verifiedMetadata(db, jobId, notes, 'recovery.ndjson');
  const profiles: Profile[] = [];
  const removed: string[] = [];
  const shelves: LibraryShelf[] = [];
  const grants: Grant[] = [];
  let section: string | undefined;
  for await (const line of manifestLines(file)) {
    const row = JSON.parse(line);
    if ('section' in row) {
      section = row.section;
      if (section === 'media') break;
    } else if (section === 'users') profiles.push(row);
    else if (section === 'removedAuthors') removed.push(row.id);
    else if (section === 'shelves') shelves.push(row);
    else if (section === 'memberships') grants.push(row);
    else throw invalidCopy();
  }
  await verifiedMetadata(db, jobId, notes, 'recovery.ndjson');
  const setup = await db.user.findFirstOrThrow({ where: { role: 'owner' }, select: { id: true, email: true } });
  const personal = await db.shelf.findFirstOrThrow({ where: { ownerId: setup.id, personal: true } });
  const owner = profiles.find((user) => user.role === 'owner');
  if (!owner || owner.disabled) throw invalidCopy();
  const original = shelves.find((s) => s.personal && s.ownerId === owner.id);
  const review: RecoveryReview = {
    originalOwner: owner.email,
    setupOwner: setup.email,
    admins: [],
    conflicts: [],
    removedAuthors: removed.length,
    disabled: 0,
    grants: grants.length,
  };
  const users = new Map([[owner.id, setup.id]]);
  const emails = new Set([setup.email.trim().toLowerCase()]);
  const accounts: Prisma.UserCreateManyInput[] = [];
  const now = new Date();
  for (const profile of profiles) {
    if (profile.id === owner.id) continue;
    const id = randomUUID();
    const { email, name, color, role, disabled } = profile;
    const normalized = email.trim().toLowerCase();
    const conflict = emails.has(normalized);
    emails.add(normalized);
    users.set(profile.id, id);
    if (conflict) review.conflicts.push(email);
    if (role === 'admin') review.admins.push(email);
    if (disabled) review.disabled++;
    // Empty password is a locked credential. Only the normal account
    // management flow can set one or grant a server-wide role.
    accounts.push({
      id,
      syncReviewId: jobId,
      name: name ?? (conflict ? email : null),
      color,
      email: conflict ? id + '@conflict.invalid' : email,
      password: '',
      disabledAt: disabled || conflict ? now : null,
    });
  }
  for (const source of removed) {
    const id = randomUUID();
    users.set(source, id);
    accounts.push({ id, email: id + '@removed.invalid', password: '', disabledAt: now, deletedAt: now });
  }
  const ids = new Map<string, string>();
  const shared = new Map<string, string>();
  const libraries: Prisma.ShelfCreateManyInput[] = [];
  for (const shelf of shelves) {
    assertValidShelfId(shelf.id);
    if (shelf === original) {
      ids.set(shelf.id, personal.id);
      continue;
    }
    const id = shelf.id === personal.id ? randomUUID() : shelf.id;
    ids.set(shelf.id, id);
    const ownerId = mapped(users, shelf.ownerId);
    if (!shelf.personal) shared.set(shelf.id, ownerId);
    libraries.push({ id, ownerId, name: shelf.name, color: shelf.color, personal: shelf.personal });
  }
  const members = grants.map(({ userId, shelfId, access }) => {
    const target = mapped(users, userId);
    if (mapped(shared, shelfId) === target) throw invalidCopy();
    return { userId: target, shelfId: mapped(ids, shelfId), access };
  });
  const mapping: RecoveryMapping = { ownerId: setup.id, personalId: personal.id, users: [...users], shelves: [...ids] };
  return { review, mapping, accounts, libraries, members };
}

export async function importAccess(db: PrismaService, job: RecoveryJob) {
  if (job.mapping) return job.mapping as unknown as RecoveryMapping;
  const { review, mapping, accounts, libraries, members } = await planRecovery(db, job.id);
  if (!isDeepStrictEqual(review, job.review)) throw invalidCopy();
  // Commit identities, permissions and their checkpoint together. Retries
  // consume the saved IDs, never a match by email or shelf name.
  await db.$transaction([
    db.user.createMany({ data: accounts }),
    db.$executeRaw`UPDATE "User" SET "syncReviewId" = ${job.id} WHERE id = ${mapping.ownerId}`,
    db.shelf.createMany({ data: libraries }),
    db.shelfMember.createMany({ data: members }),
    db.recoveryJob.update({ where: { id: job.id }, data: { mapping } }),
  ]);
  return mapping;
}
