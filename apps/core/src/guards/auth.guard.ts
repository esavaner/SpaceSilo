import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { FILE_DOWNLOAD_PATH } from '@repo/shared/common';
import type { Role, TokenPayload } from '@repo/shared/server';
import type { Request } from 'express';
import { Err } from '@/common/api-message';
import { PrismaService } from '@/common/prisma.service';
import { VIEWER_TOKEN_AUDIENCE, type ViewerTokenPayload, type ViewerUser } from '@/common/viewer-token';
import { Auth } from '@/decorators/auth.decorator';
import { SettingsService } from '@/services/settings.service';

function matchesViewerResource(request: Request, resource: ViewerTokenPayload['resource']) {
  if (resource?.kind === 'file') {
    const { shelfId, fileUri, trashId } = request.query;
    return (
      request.path.endsWith(FILE_DOWNLOAD_PATH) &&
      shelfId === resource.shelfId &&
      fileUri === resource.fileUri &&
      trashId === resource.trashId
    );
  }
  return (
    resource?.kind === 'media' &&
    (request.path.endsWith('/file') || request.path.endsWith('/preview')) &&
    request.params.id === resource.mediaId &&
    request.params.fileId === resource.fileId
  );
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService
  ) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    const auth = this.reflector.getAllAndOverride(Auth, targets);
    const roles = this.reflector.getAllAndOverride<Role[]>('roles', targets);
    const request = context.switchToHttp().getRequest<Request & { user?: ViewerUser }>();

    if (auth !== 'public') {
      try {
        request.user = await this.authenticate(request, 'access');
      } catch (error) {
        if (auth !== 'bearer-or-viewer') throw error;
        request.user = await this.authenticate(request, 'viewer');
      }
    }

    const { user } = request;
    if (roles && (!user || !roles.includes(user.role))) throw Err.Forbidden('api.commonForbidden');
    if (user) this.settings.assertServerAvailable(user.role);
    return true;
  }

  private async authenticate(request: Request, type: 'access' | 'viewer'): Promise<ViewerUser> {
    const { authorization } = request.headers;
    const header = Array.isArray(authorization) ? authorization[0] : authorization;
    const token = type === 'viewer' ? request.query.viewerToken : header?.match(/^Bearer (.+)$/i)?.[1];
    if (typeof token !== 'string' || !token) throw new UnauthorizedException();

    let payload: TokenPayload | ViewerTokenPayload;
    try {
      payload = this.jwtService.verify(token, type === 'viewer' ? { audience: VIEWER_TOKEN_AUDIENCE } : {});
    } catch {
      throw new UnauthorizedException();
    }

    const { sid, sub } = payload;
    if (payload.typ !== type || typeof sid !== 'string' || typeof sub !== 'string') throw new UnauthorizedException();
    if (
      payload.typ === 'viewer' &&
      (typeof payload.version !== 'string' || !matchesViewerResource(request, payload.resource))
    ) {
      throw new UnauthorizedException();
    }
    const user = await this.prisma.user.findFirst({
      where: {
        id: sub,
        disabledAt: null,
        deletedAt: null,
        sessions: { some: { id: sid, expiresAt: { gt: new Date() } } },
      },
      select: { role: true, email: true, syncReviewId: true },
    });
    if (!user) throw new UnauthorizedException();
    return payload.typ === 'viewer'
      ? { sub, ...user, sid, typ: 'access', viewerVersion: payload.version }
      : { ...payload, ...user };
  }
}
