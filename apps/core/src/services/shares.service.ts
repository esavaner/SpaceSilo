import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  appendToGroup,
  fitsPasswordLimit,
  getGuestPreview,
  createArchiveNamer,
  PREVIEW_TRUNCATED_HEADER,
  SUPPORTED_IMAGE_EXTENSIONS,
  SUPPORTED_VIDEO_EXTENSIONS,
  isSupportedMedia,
} from '@repo/shared/common';
import type {
  CreateShareRequest,
  GuestItem,
  GuestPage,
  OpenShareRequest,
  ShareLink,
  ShareLinkItem,
  ShareLinkResponse,
  ShareSettingsRequest,
  ShareTargetRequest,
  UpdateShareRequest,
  ShareUrlResponse,
  TokenPayload,
} from '@repo/shared/server';
import { compare, hash } from 'bcrypt';
import type { Response } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { open } from 'node:fs/promises';
import { posix } from 'node:path';
import sharp from 'sharp';
import { streamArchive } from '@/common/archive';
import { Err } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { listChildren } from '@/common/file-operations';
import { fileIdentity, listingVersion } from '@/common/file-manifest';
import { FileScope, type FileEntry } from '@/common/file-scope';
import { fileUri } from '@/common/group-path';
import { matchesThumbnail, requiresImageDerivative, verifiedMediaVersion } from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { createStreamableFile } from '@/common/stream-file';
import { GroupAccessService } from './group-access.service';
import { SettingsService } from './settings.service';

const unavailable = () => Err.NotFound('api.share.unavailable');
const pageSize = 100;
const audience = 'spacesilo-guest';
const live = () => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] });
export const grantSeconds = 600;

const orderedItems = { orderBy: { position: 'asc' } } as const;
// Gallery can promote a remaining sidecar to main. Filter before pagination as well as on reads.
const guestMediaPaths = [...SUPPORTED_IMAGE_EXTENSIONS, ...SUPPORTED_VIDEO_EXTENSIONS].map((endsWith) => ({
  path: { endsWith, mode: 'insensitive' as const },
}));
const sampleSize = 4;
// Streaming one image must not fetch the entire selection. The first two
// positions distinguish a single shared folder from an indexed selection.
function contentItems(item: string) {
  const index = Number(item.split('/', 1)[0]);
  const positions = Number.isInteger(index) && index > 1 && index <= 2147483647 ? [0, 1, index] : [0, 1];
  return { ...orderedItems, where: { position: { in: positions } } };
}

type Link = ShareLink & { items: ShareLinkItem[] };
type Target = ShareTargetRequest & { groupId: string; fileIdentity?: string | null };
type SharedFile = { entry: FileEntry; name: string; gallery: boolean; thumbnailPath?: string | null };

// Public item keys use the index in the original selection, never an arbitrary Files
// path or Gallery ID. Only a selected folder or album accepts a child below it.
function resolveItem(items: ShareLinkItem[], item: string) {
  if (items.length === 1) return { source: items[0], child: item, prefix: '' };
  const match = /^(0|[1-9]\d*)(?:\/(.+))?$/s.exec(item);
  if (!match) throw unavailable();
  const index = Number(match[1]);
  const source = items[index] ?? items.find(({ position }) => position === index);
  if (!source || source.position !== index) throw unavailable();
  return { source, child: match[2] ?? '', prefix: match[1] + '/' };
}

// Only editors can retrieve the reusable link. Keep it out of the database and request URLs.
const secretFor = (id: string) =>
  createHmac('sha256', environment.jwtSecret)
    .update('guest-link:' + id)
    .digest('base64url');
const linkUrl = (id: string): ShareUrlResponse => ({ path: '/share#' + id + '.' + secretFor(id) });

// Folders include future children. Individual selections grant only the version chosen.
function sharedIdentity({ stats }: FileEntry, expected?: string | null) {
  const identity = stats.isDirectory() ? fileIdentity(stats) : listingVersion(stats);
  if (expected !== undefined && expected !== identity) throw unavailable();
  return identity;
}

async function linkSettings({ expiresAt, password }: ShareSettingsRequest) {
  const expiry = expiresAt == null ? expiresAt : new Date(expiresAt);
  if (expiry && !(expiry.getTime() > Date.now())) throw Err.BadRequest('api.share.expiry');
  if (password && (!password.trim() || !fitsPasswordLimit(password))) throw Err.BadRequest('api.share.password');
  return { expiresAt: expiry, passwordHash: password ? await hash(password, 10) : password };
}

function fileEntry(scope: FileScope, link: Target, item: string) {
  const { groupId, target, kind } = link;
  if (
    !target ||
    fileUri(groupId, target) !== target ||
    (item && (kind !== 'folder' || fileUri(groupId, item) !== item))
  ) {
    throw unavailable();
  }
  let entry = scope.entry(groupId, target);
  if (entry.stats.isDirectory() !== (kind === 'folder')) throw unavailable();
  if (link.version !== undefined && link.version !== listingVersion(entry.stats))
    throw Err.Conflict('api.share.changed');
  const fileIdentity = sharedIdentity(entry, link.fileIdentity);
  if (item) {
    for (const name of item.split('/')) {
      if (!entry.stats.isDirectory()) throw unavailable();
      entry = scope.child(entry, name);
    }
  }
  return { entry, name: posix.basename(item || target), fileIdentity };
}

@Injectable()
export class SharesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly settings: SettingsService,
    private readonly jwt: JwtService
  ) {}

  private owned(user: Pick<TokenPayload, 'sub' | 'role'>) {
    return {
      creatorId: user.sub,
      creator: { role: user.role, disabledAt: null, deletedAt: null },
      group: this.access.accessibleGroupFilter(user, 'edit'),
    };
  }

  async list(user: TokenPayload): Promise<ShareLinkResponse[]> {
    const links = await this.prisma.shareLink.findMany({
      where: this.owned(user),
      orderBy: { createdAt: 'desc' },
      include: {
        group: { select: { name: true } },
        items: { ...orderedItems, where: { position: { lt: sampleSize } }, select: { name: true, kind: true } },
        _count: { select: { items: true } },
      },
    });
    // The edit dialog explains each kind of content, even when it falls outside the sample.
    const truncated = links.filter((link) => link._count.items > sampleSize).map((link) => link.id);
    const kinds = new Map<string, ShareLinkResponse['itemKinds']>();
    if (truncated.length) {
      const rows = await this.prisma.shareLinkItem.groupBy({
        by: ['linkId', 'kind'],
        where: { linkId: { in: truncated } },
      });
      for (const { linkId, kind } of rows) appendToGroup(kinds, linkId, kind);
    }
    return links.map((link) => ({
      id: link.id,
      itemCount: link._count.items,
      itemKinds: kinds.get(link.id) ?? [...new Set(link.items.map(({ kind }) => kind))],
      items: link.items,
      groupId: link.groupId,
      groupName: link.group.name,
      passwordProtected: !!link.passwordHash,
      views: link.views,
      revision: link.revision,
      createdAt: link.createdAt.toISOString(),
      expiresAt: link.expiresAt?.toISOString() ?? null,
      revokedAt: link.revokedAt?.toISOString() ?? null,
    }));
  }

  async create(user: TokenPayload, dto: CreateShareRequest) {
    const { groupId } = dto;
    await this.access.assert(user, groupId, 'edit');
    const settings = await linkSettings(dto);
    const selected: Omit<ShareLinkItem, 'linkId'>[] = [];
    const seen = new Set<string>();
    for (const { kind, target, version } of dto.items) {
      if (target.startsWith('/') || seen.has(kind + ':' + target)) throw Err.BadRequest('api.commonErrorBadRequest');
      seen.add(kind + ':' + target);
      const source = await this.describe({ groupId, kind, target, version });
      selected.push({
        position: selected.length,
        kind,
        target,
        name: source.name,
        fileIdentity: 'fileIdentity' in source ? source.fileIdentity : null,
      });
    }
    const { id } = await this.prisma.shareLink.create({
      data: { creatorId: user.sub, groupId, items: { createMany: { data: selected } }, ...settings },
    });
    return linkUrl(id);
  }

  async copy(user: TokenPayload, id: string) {
    const link = await this.prisma.shareLink.findFirst({
      where: { id, ...this.owned(user), ...live() },
      include: { items: orderedItems },
    });
    if (!link) throw unavailable();
    // Copy only needs one surviving item.
    if ((await this.selectedItems(link).next()).done) throw unavailable();
    return linkUrl(id);
  }

  async update(user: TokenPayload, id: string, dto: UpdateShareRequest) {
    const settings = await linkSettings(dto);
    const { count } = await this.prisma.shareLink.updateMany({
      where: { id, revision: dto.revision, ...this.owned(user), ...live() },
      data: { ...settings, revision: { increment: 1 } },
    });
    if (!count) throw unavailable();
  }

  async revoke(user: TokenPayload, id: string) {
    const { count } = await this.prisma.shareLink.updateMany({
      where: { id, ...this.owned(user), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!count) throw unavailable();
  }

  private async active(id: string, revision?: number, item?: string) {
    this.settings.assertServerAvailable('user');
    const link = await this.prisma.shareLink.findFirst({
      where: {
        id,
        revision,
        ...live(),
        creator: { disabledAt: null, deletedAt: null },
      },
      include: { creator: { select: { role: true } }, items: item === undefined ? orderedItems : contentItems(item) },
    });
    if (!link) throw unavailable();
    const group = await this.prisma.group.findFirst({
      where: {
        id: link.groupId,
        ...this.access.accessibleGroupFilter({ sub: link.creatorId, role: link.creator.role }, 'edit'),
      },
      select: { id: true },
    });
    if (!group) throw unavailable();
    return link;
  }

  async open(id: string, { secret, password }: OpenShareRequest) {
    if (!timingSafeEqual(Buffer.from(secretFor(id)), Buffer.from(secret))) throw unavailable();
    const link = await this.active(id);
    if (
      link.passwordHash &&
      (!password || !fitsPasswordLimit(password) || !(await compare(password, link.passwordHash)))
    ) {
      throw Err.Unauthorized('api.share.password');
    }
    const page = await this.page(link);
    // Recheck the creator and link after password verification and directory enumeration.
    const { count } = await this.prisma.shareLink.updateMany({
      where: {
        id,
        revision: link.revision,
        ...live(),
        ...this.owned({ sub: link.creatorId, role: link.creator.role }),
      },
      data: { views: { increment: 1 } },
    });
    if (!count) throw unavailable();
    const grant = this.jwt.sign(
      { sub: id, typ: 'guest', revision: link.revision },
      { audience, expiresIn: grantSeconds }
    );
    return { page, grant };
  }

  authorize(id: string, grant: string, item?: string) {
    try {
      const payload = this.jwt.verify(grant, { audience, subject: id });
      if (payload.typ !== 'guest' || !Number.isInteger(payload.revision)) throw unavailable();
      return this.active(id, payload.revision, item);
    } catch {
      throw Err.Unauthorized('api.share.unavailable');
    }
  }

  private async album({ target, groupId }: Target) {
    const album = await this.prisma.album.findFirst({
      where: { id: target, groupId, deletedAt: null },
      select: { name: true },
    });
    if (!album) throw unavailable();
    return album;
  }

  private async mediaEntry(
    scope: FileScope,
    { target, groupId, kind, fileIdentity, version: selectedVersion }: Target,
    item: string
  ) {
    if ((kind === 'album') !== !!item) throw unavailable();
    const media = await this.prisma.media.findFirst({
      where: {
        id: item || target,
        groupId,
        deletedAt: null,
        ...(kind === 'album' && { albums: { some: { id: target, groupId, deletedAt: null } } }),
      },
      select: {
        path: true,
        hash: true,
        updatedAt: true,
        thumbnailPath: true,
        files: {
          where: { available: true, role: 'main' },
          select: { path: true, hash: true, size: true, fileVersion: true },
        },
      },
    });
    if (!media || !isSupportedMedia(media.path)) throw unavailable();
    if (selectedVersion !== undefined && selectedVersion !== media.updatedAt.toISOString()) {
      throw Err.Conflict('api.share.changed');
    }
    const main = media.files.find((file) => file.path === media.path && file.hash === media.hash);
    if (!main) throw unavailable();
    const entry = scope.storedFile(groupId, media.path);
    const identity = kind === 'media' ? sharedIdentity(entry, fileIdentity) : null;
    if (!(await verifiedMediaVersion(entry.path, main))) throw unavailable();
    if (media.thumbnailPath && !matchesThumbnail(groupId, media.hash, media.thumbnailPath)) throw unavailable();
    return {
      entry,
      name: posix.basename(media.path),
      thumbnailPath: media.thumbnailPath,
      fileIdentity: identity,
    };
  }

  private async describe(link: Target) {
    if (link.kind === 'album') return this.album(link);
    using scope = new FileScope(link.kind === 'media' ? environment.storagePath : environment.filesPath);
    const { name, fileIdentity } =
      link.kind === 'media' ? await this.mediaEntry(scope, link, '') : fileEntry(scope, link, '');
    return { name, fileIdentity };
  }

  private async *selectedItems(link: Link, signal?: AbortSignal): AsyncGenerator<GuestItem> {
    for (const source of link.items) {
      signal?.throwIfAborted();
      try {
        const { name } = await this.describe({ ...source, groupId: link.groupId });
        const folder = source.kind === 'folder' || source.kind === 'album';
        yield {
          name,
          item: String(source.position),
          kind: source.kind,
          preview: folder ? 'folder' : getGuestPreview(name, source.kind === 'media'),
        };
      } catch (error) {
        // A removed item must neither expose its former name nor renumber siblings.
        if (!(error instanceof NotFoundException || error instanceof BadRequestException)) throw error;
      }
    }
  }

  async page(link: Link, item = '', skip = 0, archive?: AbortSignal): Promise<GuestPage> {
    // A ZIP needs every child. Reopening at each browser page would rescan all earlier entries.
    const collect = async (name: string | null, children: AsyncIterable<GuestItem>): Promise<GuestPage> => {
      const items: GuestItem[] = [];
      let remaining = skip;
      for await (const child of children) {
        archive?.throwIfAborted();
        if (remaining-- > 0) continue;
        if (!archive && items.length === pageSize) return { name, collection: true, items, hasMore: true };
        items.push(child);
      }
      if (name === null && !items.length && !skip) throw unavailable();
      return { name, collection: true, items, hasMore: false };
    };
    const selected = link.items;
    if (selected.length > 1 && !item) return collect(null, this.selectedItems(link, archive));
    const { source, child, prefix } = resolveItem(selected, item);
    const { kind, target } = source;
    const { groupId } = link;
    const root = { ...source, groupId };
    if (kind === 'album') {
      if (child) throw unavailable();
      const { name } = await this.album(root);
      const media = await this.prisma.media.findMany({
        where: {
          groupId,
          deletedAt: null,
          albums: { some: { id: target, groupId, deletedAt: null } },
          OR: guestMediaPaths,
          files: { some: { available: true, role: 'main' } },
        },
        select: { id: true, path: true },
        orderBy: [{ capturedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize + 1,
      });
      const items = media.slice(0, pageSize).map<GuestItem>((photo) => {
        const name = posix.basename(photo.path);
        return { name, kind: 'media', item: prefix + photo.id, preview: getGuestPreview(name, true) };
      });
      return { name, collection: true, items, hasMore: media.length > pageSize };
    }
    if (kind === 'folder') {
      using scope = new FileScope();
      const { entry, name } = fileEntry(scope, root, child);
      if (!entry.stats.isDirectory()) throw unavailable();
      async function* children(): AsyncGenerator<GuestItem> {
        for await (const { name, uri, stats } of listChildren(entry, child, { signal: archive })) {
          const folder = stats.isDirectory();
          yield {
            name,
            item: prefix + uri,
            kind: folder ? 'folder' : 'file',
            preview: folder ? 'folder' : getGuestPreview(name),
          };
        }
      }
      return await collect(name, children());
    }
    if (child || prefix) throw unavailable();
    const { name } = await this.describe(root);
    return {
      name,
      collection: false,
      items: [{ name, kind, item: '', preview: getGuestPreview(name, kind === 'media') }],
      hasMore: false,
    };
  }

  async archive(link: Link, item: string, signal: AbortSignal) {
    const entries: { name: string; item: string; stats?: FileEntry['stats'] }[] = [];

    // Walk the same guest-visible tree as the browser, including pages the guest
    // hasn't loaded. Never expose parent paths or accept an arbitrary ZIP manifest.
    const visit = async (directory: string, prefix: string) => {
      const entryName = createArchiveNamer();
      let skip = 0;
      for (;;) {
        signal.throwIfAborted();
        const page = await this.page(link, directory, skip, signal);
        if (!page.collection) throw unavailable();
        for (const child of page.items) {
          signal.throwIfAborted();
          const folder = child.preview === 'folder';
          // Album titles are free text, never directory paths.
          const base = child.kind === 'album' ? child.name.replace(/[\\/:]/g, '_').replace(/^[. ]+$/, '_') : child.name;
          if (base.includes('/')) throw unavailable();
          const name = prefix + entryName(base, folder);
          if (folder) {
            entries.push({ name, item: child.item });
            await visit(child.item, name + '/');
          } else {
            const stats = await this.withFile(link, child.item, async ({ entry }) => entry.stats);
            entries.push({ name, item: child.item, stats });
          }
        }
        if (!page.hasMore) break;
        skip += page.items.length;
      }
    };
    await visit(item, '');
    await this.active(link.id, link.revision);
    return streamArchive(entries, 'shared', signal, ({ item }) =>
      this.withFile(link, item, ({ entry }) => open(entry.path, 'r'))
    );
  }

  private async withFile<T>(link: Link, item: string, read: (file: SharedFile) => Promise<T>) {
    const { source: selected, child } = resolveItem(link.items, item);
    const root = { ...selected, groupId: link.groupId };
    const gallery = root.kind === 'media' || root.kind === 'album';
    using scope = new FileScope(gallery ? environment.storagePath : environment.filesPath);
    const source = gallery ? await this.mediaEntry(scope, root, child) : fileEntry(scope, root, child);
    if (!source.entry.stats.isFile()) throw unavailable();
    return await read({ ...source, gallery });
  }

  content(link: Link, item: string, mode: 'preview' | 'thumbnail' | 'download', response: Response, range?: string) {
    return this.withFile(link, item, (file) => this.sendFile(file, mode, response, range));
  }

  private async sendFile(
    { entry, name, gallery, thumbnailPath }: SharedFile,
    mode: 'preview' | 'thumbnail' | 'download',
    response: Response,
    range?: string
  ) {
    const download = mode === 'download';
    const thumbnail = mode === 'thumbnail';
    const preview = getGuestPreview(name, gallery);
    if (!download) {
      // Never inline active documents or fall back to an original when a preview fails.
      if (thumbnail && !gallery) throw unavailable();
      if (preview === 'image' || thumbnail) {
        using scope = new FileScope(environment.appDataPath);
        let imagePath = entry.path;
        if (
          (thumbnail && thumbnailPath) ||
          preview !== 'image' ||
          requiresImageDerivative(name) ||
          entry.stats.size > 64 * 1024 * 1024
        ) {
          if (!thumbnailPath) throw unavailable();
          imagePath = scope.storedFile('thumbnails', thumbnailPath).path;
        }
        const size = thumbnail ? 384 : 1920;
        const image = await sharp(imagePath, { limitInputPixels: 80_000_000 })
          .autoOrient()
          .resize(size, size, { fit: 'inside', withoutEnlargement: true })
          .jpeg()
          .toBuffer()
          .catch(() => {
            throw unavailable();
          });
        return new StreamableFile(image, { type: 'image/jpeg' });
      }
      if (preview === 'text') {
        await using file = await open(entry.path);
        const { buffer, bytesRead } = await file.read(Buffer.alloc(64 * 1024));
        if (bytesRead < entry.stats.size) response.setHeader(PREVIEW_TRUNCATED_HEADER, 'true');
        return new StreamableFile(buffer.subarray(0, bytesRead), { type: 'text/plain; charset=utf-8' });
      }
      if (preview !== 'audio' && preview !== 'video') throw unavailable();
    }
    response.vary('Cookie');
    return createStreamableFile(entry.path, response, range, name, download ? 'attachment' : 'inline');
  }
}
