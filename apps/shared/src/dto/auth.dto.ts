import { IsEmail, Matches } from 'class-validator';
import { NonEmptyString, OptionalString } from './validation';

import type { UserResponse } from './user.dto';

/* ------------------------- Requests -------------------------- */

export class LoginRequest {
  @IsEmail()
  email!: string;

  @NonEmptyString()
  password!: string;
}

export class SetupRequest extends LoginRequest {
  @NonEmptyString()
  @Matches(/\S/)
  serverName!: string;

  @OptionalString()
  name?: string;
}

export class RefreshRequest {
  @NonEmptyString()
  refreshToken!: string;
}

/* ------------------------- Responses ------------------------- */

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: UserResponse;
}

export interface SessionResponse {
  id: string;
  deviceLabel: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}
