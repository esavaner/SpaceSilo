import type { JwtService } from '@nestjs/jwt';
import type { TokenPayload } from '@repo/shared/server';
import type { Stats } from 'node:fs';
import { Err } from './api-message';
import { listingVersion } from './file-manifest';

export const VIEWER_TOKEN_AUDIENCE = 'stowfinch-viewer';

export type ViewerUser = TokenPayload & { viewerVersion?: string };

export function assertViewerVersion(user: ViewerUser, stats: Stats) {
  if (user.viewerVersion !== undefined && user.viewerVersion !== listingVersion(stats)) {
    throw Err.NotFound('api.filesFileErrorNotFound');
  }
}

type ViewerTokenResource =
  | { kind: 'file'; shelfId: string; fileUri: string; trashId?: string }
  | { kind: 'media'; mediaId: string; fileId?: string };

export type ViewerTokenPayload = {
  sub: string;
  sid: string;
  typ: 'viewer';
  resource: ViewerTokenResource;
  version: string;
  aud: string;
  iat?: number;
  exp?: number;
};

export const signViewerToken = (jwtService: JwtService, user: TokenPayload, stats: Stats, resource: ViewerTokenResource) =>
  jwtService.sign(
    {
      sub: user.sub,
      sid: user.sid,
      typ: 'viewer',
      resource,
      version: listingVersion(stats),
    },
    { audience: VIEWER_TOKEN_AUDIENCE, expiresIn: '1h' }
  );
