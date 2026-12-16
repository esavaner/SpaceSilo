import { IsEmail, IsEnum, IsHexColor, IsIn, IsOptional, IsStrongPassword } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalString } from './validation';

import { Prisma, Role } from '../prisma/generated/client';

/* ------------------------- Requests -------------------------- */

export class CreateUserRequest {
  @IsEmail()
  email!: string;

  @NonEmptyString()
  password!: string;

  @OptionalString()
  name?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @NonEmptyString()
  groupId?: string;

  @IsOptional()
  settings?: Prisma.InputJsonValue | null;
}

export class UpdateUserRequest {
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @NonEmptyString()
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

export type PersonalGroupDeleteAction = 'transfer' | 'delete';

export class DeleteUserRequest {
  @IsIn(['transfer', 'delete'])
  personalGroupAction!: PersonalGroupDeleteAction;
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

/* ------------------------- Responses ------------------------- */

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
