import { IsBoolean, IsDate, IsEmail, IsString, Matches, ValidateNested } from 'class-validator';
import { NonEmptyString, OptionalString } from './validation';
import { Type } from 'class-transformer';

import { UserResponse } from './user.dto';

/* ------------------------- Requests -------------------------- */

export class LoginRequest {
  @IsEmail()
  email!: string;

  @NonEmptyString()
  password!: string;
}

export class SetupRequest {
  @IsEmail()
  email!: string;

  @NonEmptyString()
  @Matches(/\S/)
  serverName!: string;

  @NonEmptyString()
  password!: string;

  @OptionalString()
  name?: string;
}

export class RefreshRequest {
  @NonEmptyString()
  refreshToken!: string;
}

/* ------------------------- Responses ------------------------- */

export class AuthResponse {
  @NonEmptyString()
  accessToken!: string;

  @NonEmptyString()
  refreshToken!: string;

  @ValidateNested()
  @Type(() => UserResponse)
  user!: UserResponse;
}

export class RefreshResponse extends AuthResponse {}

export class SessionResponse {
  @IsString()
  id!: string;

  @OptionalString()
  deviceLabel!: string | null;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  lastUsedAt!: Date;

  @IsDate()
  expiresAt!: Date;

  @IsBoolean()
  isCurrent!: boolean;
}
