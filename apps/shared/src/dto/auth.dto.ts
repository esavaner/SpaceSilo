import { IsEmail, Matches } from 'class-validator';
import { NonEmptyString, OptionalString } from './validation';

import type { UserResponse } from './user.dto';
import type { ServerStateResponse } from './server.dto';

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

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: UserResponse;
  server: ServerStateResponse;
}

export interface SessionResponse {
  id: string;
  deviceLabel: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}
