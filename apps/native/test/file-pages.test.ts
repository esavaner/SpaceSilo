import { expect, it } from 'vitest';
import { createArchiveNamer, fileComparator, numberedFilename } from '@repo/shared/common';
import { FILE_PAGE_SIZE, getFileKey, mergeFilePages, type FileListItem } from '../src/utils/file-pages';

const byName = { sort: 'name', order: 1 } as const;
const file = (serverId: string, name: string): FileListItem => ({
  serverId,
  shelfId: 'shelf',
  name,
  uri: name,
  isDirectory: false,
  modificationTime: new Date(0),
});

const rows = (serverId: string, offset = 0) =>
  Array.from({ length: FILE_PAGE_SIZE + 1 }, (_, index) => file(serverId, String(2 * index + offset).padStart(3, '0')));

it('keeps literal names and extension case when numbering upload collisions', () => {
  expect(numberedFilename('a#b.edit.JPG', 2)).toBe('a#b.edit (2).JPG');
  expect(numberedFilename('.env', 1)).toBe('.env (1)');
  expect(numberedFilename('folder.v2', 1, true)).toBe('folder.v2 (1)');
});

it('resumes ZIP numbering past occupied names and keeps folder suffixes separate', () => {
  let probes = 0;
  const name = createArchiveNamer((value) => {
    probes++;
    return value.toLowerCase();
  });
  expect(name('PHOTO (1).jpg')).toBe('PHOTO (1).jpg');
  expect(name('photo.JPG')).toBe('photo.JPG');
  for (let i = 2; i <= 100; i++) expect(name('photo.JPG')).toBe(`photo (${i}).JPG`);
  expect(name('photo.JPG', true)).toBe('photo.JPG (1)');
  expect(name('photo.JPG')).toBe('photo (101).JPG');
  expect(probes).toBeLessThan(400);
});

it('advances the earliest unfinished server without exposing later rows ahead of unseen files', () => {
  const even = rows('a');
  const odd = rows('b', 1);
  const a = { serverId: 'a', pages: [even], isError: false };
  const b = { serverId: 'b', pages: [odd], isError: false };
  const first = mergeFilePages([b, a], byName);
  expect(first.next).toEqual({ serverId: 'a', page: 1 });
  expect(first.items).toHaveLength(FILE_PAGE_SIZE * 2 - 1);
  expect(first.items.at(-1)).toEqual(even.at(-2));
  const waiting = mergeFilePages([b, { ...a, pages: [even, undefined] }], byName);
  expect(waiting.items).toEqual(first.items);
  expect(waiting.next).toBeUndefined();
  a.pages.push(even.slice(-1));
  expect(mergeFilePages([b, a], byName).next).toEqual({ serverId: 'b', page: 1 });
  b.pages.push(odd.slice(-1));
  const final = mergeFilePages([b, a], byName);
  expect(final.items).toEqual([...even, ...odd].sort(fileComparator(byName)));
  expect(final.next).toBeUndefined();
});

it('keeps healthy results and earlier pages visible when another server is slow or fails', () => {
  const healthy = { serverId: 'b', pages: [rows('b', 1)], isError: false };
  const slow = { serverId: 'a', pages: [undefined], isError: false };
  const partial = mergeFilePages([slow, healthy], byName);
  expect(partial.items).toHaveLength(FILE_PAGE_SIZE);
  expect(partial.next?.serverId).toBe('b');
  const failed = { ...slow, pages: [rows('a'), undefined], isError: true };
  const result = mergeFilePages([failed, healthy], byName);
  expect(result.next?.serverId).toBe('b');
  expect(result.items).toHaveLength(FILE_PAGE_SIZE * 2);
});

it('deduplicates shifted offsets, stops on a shorter refresh, and preserves distinct shelf and server ties', () => {
  const page = rows('a');
  const last = page[FILE_PAGE_SIZE - 1];
  const a = { serverId: 'a', pages: [page, [last, page[FILE_PAGE_SIZE]]], isError: false };
  expect(mergeFilePages([a], byName).items).toEqual(page);
  a.pages[0] = [{ ...last, shelfId: 'other' }, last];
  const b = { serverId: 'b', pages: [[{ ...last, serverId: 'b' }]], isError: false };
  const result = mergeFilePages([b, a], byName);
  expect(result.items.map(getFileKey)).toEqual([`a:other:${last.uri}`, `a:shelf:${last.uri}`, `b:shelf:${last.uri}`]);
  expect(result.next).toBeUndefined();
});

it('keeps directories first for descending dates across JSON and in-memory records', () => {
  const old = file('a', 'old');
  const recent = { ...file('b', 'new'), modificationTime: '2026-01-01T00:00:00.000Z' };
  const folder = { ...file('b', 'folder'), isDirectory: true };
  expect([old, recent, folder].sort(fileComparator({ sort: 'date', order: -1 }))).toEqual([folder, recent, old]);
});
