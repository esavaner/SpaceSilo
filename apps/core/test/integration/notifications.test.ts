import type { NotificationResponse, UploadNotificationRequest } from '@repo/shared/common';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { type CoreFixture, startCore, expectStatus, httpRequest, setupAccounts } from '../fixtures/core';

let fixture: CoreFixture;
let url: string;
let owner: string;
let member: string;
let userId: string;

const request = (token: string, method: string, path: string, body?: object, status = 200) =>
  expectStatus(status, httpRequest(url + path, { token, method, body }));
const list = async (token: string): Promise<NotificationResponse[]> =>
  (await (await request(token, 'GET', '/notifications')).json()).items;
const setRead = (token: string, read: boolean, id?: string) =>
  request(token, 'PATCH', '/notifications', { read, id }, 204);
const upload = (token: string, body: object, status = 204) =>
  request(token, 'POST', '/notifications/upload', body, status);
const batch: UploadNotificationRequest = {
  batchId: 'batch-1',
  source: 'phone',
  uploaded: 2,
  duplicates: 1,
  skipped: 0,
  canceled: 0,
  failed: 1,
  albumWarning: false,
};

beforeAll(async () => {
  fixture = await startCore();
  url = fixture.apiUrl;
  ({ owner, userId, token: member } = await setupAccounts(url, 'member'));
}, 120_000);

beforeEach(async () => {
  await fixture.prisma.shelfInvite.deleteMany();
  await fixture.prisma.notification.deleteMany();
});

it('requires a session and accepts only summary data for the caller', async () => {
  await request('', 'GET', '/notifications', undefined, 401);
  await upload(member, { ...batch, userId }, 400);
  await upload(member, { ...batch, batchId: '/private/path' }, 400);
  await upload(member, { ...batch, source: 'backup' }, 400);
  await upload(member, { ...batch, failed: -1 }, 400);
  await request(member, 'PATCH', '/notifications', { read: false }, 400);
  expect(await list(member)).toEqual([]);
});

it('skips unchanged history bodies and rechecks the caller, read state and outcome on every poll', async () => {
  await upload(member, batch);
  const { revision, items } = await (await request(member, 'GET', '/notifications')).json();
  expect(revision).toBeTruthy();
  const path = '/notifications?revision=' + revision;
  expect(await (await request(member, 'GET', path, undefined, 204)).text()).toBe('');
  await request('', 'GET', path, undefined, 401);
  expect(await (await request(owner, 'GET', path)).json()).toMatchObject({ items: [] });
  await setRead(member, true, items[0].id);
  expect(await (await request(member, 'GET', path)).json()).toMatchObject({ items: [{ read: true }] });
  await upload(member, { ...batch, uploaded: 5 });
  expect(await (await request(member, 'GET', path)).json()).toMatchObject({ items: [{ event: { uploaded: 5 } }] });
});

it('deduplicates uploads per account, preserves reads on replay and updates changed retry totals in place', async () => {
  await Promise.all([upload(member, batch), upload(member, batch), upload(owner, batch)]);
  const [entry] = await list(member);
  expect(entry.event).toMatchObject({ kind: 'upload', source: 'phone', uploaded: 2, duplicates: 1, failed: 1 });
  expect(entry.event).not.toHaveProperty('batchId');
  await setRead(owner, true, entry.id);
  expect(await list(member)).toEqual([{ ...entry, read: false }]);
  await setRead(member, true, entry.id);
  await upload(member, batch);
  expect(await list(member)).toEqual([{ ...entry, read: true }]);
  await upload(member, { ...batch, uploaded: 3, failed: 0 });
  expect(await list(member)).toMatchObject([{ id: entry.id, read: false, event: { uploaded: 3, failed: 0 } }]);
  expect(await list(owner)).toMatchObject([{ read: false, event: { uploaded: 2, failed: 1 } }]);
});

it('keeps pending invitations live across read changes, replies, reissues and shelf removal', async () => {
  const members = [{ userId, access: 'edit' }];
  await upload(member, batch);
  const { id } = await (await request(owner, 'POST', '/shelves', { name: 'Trips', members }, 201)).json();
  const reissue = () => request(owner, 'PATCH', `/shelves/${id}/add_members`, { members });
  const invites = async () => (await list(member)).filter((row) => row.event.kind === 'invite');
  const [entry] = await invites();
  expect(entry).toMatchObject({
    read: false,
    event: { invite: { access: 'edit', shelf: { name: 'Trips' }, inviter: { name: 'Owner' } } },
  });
  expect((await list(owner)).some((row) => row.event.kind === 'invite')).toBe(false);
  await setRead(owner, true, entry.id);
  expect((await invites())[0].read).toBe(false);
  await setRead(member, true);
  expect((await list(member)).every((row) => row.read)).toBe(true);
  await setRead(member, false, entry.id);
  expect((await invites())[0].read).toBe(false);
  await setRead(member, true, entry.id);
  await reissue();
  expect(await invites()).toMatchObject([{ read: false }]);
  if (entry.event.kind !== 'invite') throw new Error('Expected invitation');
  const path = `/shelves/invites/${entry.event.invite.id}`;
  await request(member, 'POST', path + '/decline');
  expect(await invites()).toEqual([]);
  await reissue();
  await request(member, 'POST', path + '/accept');
  expect(await invites()).toEqual([]);
  await request(owner, 'PATCH', `/shelves/${id}/remove_member`, { userId });
  await reissue();
  await fixture.prisma.shelf.update({ where: { id }, data: { personal: true } });
  expect(await invites()).toEqual([]);
  await fixture.prisma.shelf.update({ where: { id }, data: { personal: false } });
  expect(await invites()).toHaveLength(1);
  await request(owner, 'DELETE', `/shelves/${id}`);
  expect(await invites()).toEqual([]);
});

it('bounds history per account without evicting unanswered invitations', async () => {
  const { prisma } = fixture;
  await upload(owner, batch);
  await request(owner, 'POST', '/shelves', { name: 'Family', members: [{ userId }] }, 201);
  await prisma.notification.createMany({
    data: Array.from({ length: 55 }, (_, i) => ({
      userId,
      key: 'upload:previous-' + i,
      event: { ...batch, kind: 'upload' },
      createdAt: new Date(i),
    })),
  });
  await upload(member, { ...batch, batchId: 'newest', source: 'gallery' });
  const rows = await list(member);
  expect(rows).toHaveLength(51);
  expect(rows[0].event).toMatchObject({ kind: 'upload', source: 'gallery' });
  expect(rows.some((row) => row.event.kind === 'invite')).toBe(true);
  expect(await prisma.notification.count({ where: { userId } })).toBe(50);
  expect(await list(owner)).toHaveLength(1);
});
