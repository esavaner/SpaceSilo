import type { JwtService } from '@nestjs/jwt';
import type { Role } from '@repo/shared/common';
import type { TokenPayload } from '@repo/shared/server';

export const VIEWER_TOKEN_AUDIENCE = 'spacesilo-viewer';

export type ViewerTokenResource =
  | { kind: 'file'; groupId: string; fileUri: string; trashId?: string }
  | { kind: 'media'; mediaId: string; fileId?: string };

export type ViewerTokenPayload = {
  sub: string;
  email: string;
  role: Role;
  sid: string;
  typ: 'viewer';
  resource: ViewerTokenResource;
  aud: string;
  iat?: number;
  exp?: number;
};

export const signViewerToken = (jwtService: JwtService, user: TokenPayload, resource: ViewerTokenResource) =>
  jwtService.sign(
    {
      sub: user.sub,
      email: user.email,
      role: user.role,
      sid: user.sid,
      typ: 'viewer',
      resource,
    },
    { audience: VIEWER_TOKEN_AUDIENCE, expiresIn: '1h' }
  );
