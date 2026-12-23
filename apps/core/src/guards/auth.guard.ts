import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthType } from '../decorators/auth.decorator';
import { Request } from 'express';
import { JwtService } from '@nestjs/jwt';
import { type TokenPayload } from '@repo/shared/server';
import { PrismaService } from '@/common/prisma.service';
import { VIEWER_TOKEN_AUDIENCE, type ViewerTokenPayload, type ViewerUser } from '@/common/viewer-token';

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly authTypeMap: Record<AuthType, CanActivate>;

  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService
  ) {
    this.authTypeMap = {
      [AuthType.Bearer]: {
        canActivate: async (context: ExecutionContext): Promise<boolean> => {
          const request = context.switchToHttp().getRequest<Request & { user?: TokenPayload }>();
          const authHeader = request.headers['authorization'];
          const bearer = typeof authHeader === 'string' ? authHeader : Array.isArray(authHeader) ? authHeader[0] : '';
          const token = bearer?.toLowerCase().startsWith('bearer ') ? bearer.slice(7) : null;

          if (!token) {
            throw new UnauthorizedException();
          }
          let payload: TokenPayload;
          try {
            payload = this.jwtService.verify<TokenPayload>(token);
          } catch {
            throw new UnauthorizedException();
          }
          if (payload.typ !== 'access' || typeof payload.sid !== 'string' || typeof payload.sub !== 'string') {
            throw new UnauthorizedException();
          }
          request.user = { ...payload, ...(await this.sessionUser(payload)) };
          return true;
        },
      },
      [AuthType.None]: { canActivate: () => true },
      [AuthType.Viewer]: {
        canActivate: async (context: ExecutionContext): Promise<boolean> => {
          const request = context.switchToHttp().getRequest<Request & { user?: ViewerUser }>();
          const tokenValue = request.query.viewerToken;
          const token = typeof tokenValue === 'string' ? tokenValue : undefined;
          if (!token) {
            throw new UnauthorizedException();
          }

          let payload: ViewerTokenPayload;
          try {
            payload = this.jwtService.verify<ViewerTokenPayload>(token, { audience: VIEWER_TOKEN_AUDIENCE });
          } catch {
            throw new UnauthorizedException();
          }

          const resource = payload.resource;
          const queryValue = (key: string) => {
            const value = request.query[key];
            return typeof value === 'string' ? value : undefined;
          };
          const matchesFile =
            resource?.kind === 'file' &&
            request.path.endsWith('/files/download') &&
            queryValue('groupId') === resource.groupId &&
            queryValue('fileUri') === resource.fileUri &&
            request.query.trashId === resource.trashId;
          const matchesMedia =
            resource?.kind === 'media' &&
            (request.path.endsWith('/file') || request.path.endsWith('/preview')) &&
            request.params.id === resource.mediaId &&
            request.params.fileId === resource.fileId;

          if (
            payload.typ !== 'viewer' ||
            typeof payload.version !== 'string' ||
            typeof payload.sid !== 'string' ||
            typeof payload.sub !== 'string' ||
            (!matchesFile && !matchesMedia)
          ) {
            throw new UnauthorizedException();
          }

          request.user = {
            sub: payload.sub,
            ...(await this.sessionUser(payload)),
            sid: payload.sid,
            typ: 'access',
            viewerVersion: payload.version,
          };
          return true;
        },
      },
    };
  }

  private async sessionUser({ sid, sub }: Pick<TokenPayload, 'sid' | 'sub'>) {
    const session = await this.prisma.session.findFirst({
      where: { id: sid, userId: sub, expiresAt: { gt: new Date() }, user: { disabledAt: null, deletedAt: null } },
      select: { user: { select: { role: true, email: true } } },
    });
    if (!session) throw new UnauthorizedException();
    return session.user;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const authTypes = this.reflector?.getAllAndOverride<AuthType[]>('authType', [
      context.getHandler(),
      context.getClass(),
    ]) ?? [AuthType.Bearer];
    let error = new UnauthorizedException();

    for (const type of authTypes) {
      const canActivate = await Promise.resolve(this.authTypeMap[type]?.canActivate(context)).catch((err) => {
        error = err;
      });

      if (canActivate) {
        return true;
      }
    }
    throw error;
  }
}
