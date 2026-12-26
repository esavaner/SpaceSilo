import { IsEmail, IsEnum, IsHexColor, IsIn, IsOptional, IsStrongPassword } from 'class-validator';
import { LoginRequest } from './auth.dto';
import { NonEmptyString, OptionalBoolean, OptionalNonEmptyString, OptionalString } from './validation';

import { Prisma, Role } from '../prisma/generated/client';

export class CreateUserRequest extends LoginRequest {
  @OptionalString()
  name?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @OptionalNonEmptyString()
  shelfId?: string;

  @IsOptional()
  settings?: Prisma.InputJsonValue | null;
}

export class UpdateUserRequest {
  @IsOptional()
  @IsEmail()
  email?: string;

  @OptionalNonEmptyString()
  password?: string;

  @OptionalString()
  name?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @OptionalBoolean()
  disabled?: boolean;

  @IsOptional()
  settings?: Prisma.InputJsonValue | null;
}

export type PersonalShelfDeleteAction = 'transfer' | 'delete';

export class DeleteUserRequest {
  @IsIn(['transfer', 'delete'])
  personalShelfAction!: PersonalShelfDeleteAction;
}

export class UpdateProfileRequest {
  @OptionalString()
  name?: string;

  @OptionalString()
  @IsHexColor()
  color?: string | null;
}

export class ChangePasswordRequest {
  @NonEmptyString()
  currentPassword!: string;

  @NonEmptyString()
  @IsStrongPassword({
    minLength: 8,
    minLowercase: 1,
    minUppercase: 1,
    minNumbers: 1,
    minSymbols: 0,
  })
  newPassword!: string;
}

export interface UserSearchResponse {
  id: string;
  email: string;
  name?: string | null;
}

export interface UserResponse extends UserSearchResponse {
  color?: string | null;
  role: Role;
  createdAt: Date;
  updatedAt: Date;
  disabledAt?: Date | null;
  deletedAt?: Date | null;
  settings?: Prisma.JsonValue | null;
}
