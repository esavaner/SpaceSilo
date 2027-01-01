import type { Role } from '../prisma/generated/client';

export type TokenPayload = {
  sub: string;
  email: string;
  role: Role;
  sid: string;
  syncReviewId?: string | null;
  typ: 'access' | 'refresh';
  iat?: number;
  exp?: number;
};
