import { IsBoolean, IsDate, IsEmail, IsNotEmpty, IsOptional, IsString, Matches, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

import { UserResponse } from './user.dto';

/* ------------------------- Requests -------------------------- */

export class LoginRequest {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;
}

export class SetupRequest {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  serverName!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;

  @IsOptional()
  @IsString()
  name?: string;
}

export class RefreshRequest {
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}

/* ------------------------- Responses ------------------------- */

export class AuthResponse {
  @IsString()
  @IsNotEmpty()
  accessToken!: string;

  @IsString()
  @IsNotEmpty()
  refreshToken!: string;

  @ValidateNested()
  @Type(() => UserResponse)
  user!: UserResponse;
}

export class RefreshResponse {
  @IsString()
  @IsNotEmpty()
  accessToken!: string;

  @IsString()
  @IsNotEmpty()
  refreshToken!: string;

  @ValidateNested()
  @Type(() => UserResponse)
  user!: UserResponse;
}

export class SessionResponse {
  @IsString()
  id!: string;

  @IsOptional()
  @IsString()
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
