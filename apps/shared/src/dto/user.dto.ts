import { IsDate, IsEmail, IsEnum, IsHexColor, IsIn, IsOptional, IsString, IsStrongPassword } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalDate, OptionalString, StringArray } from './validation';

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

export class UserSearchResponse {
  @IsString()
  id!: string;

  @IsEmail()
  email!: string;

  @OptionalString()
  name?: string | null;
}

export class UserResponse {
  @IsString()
  id!: string;

  @IsEmail()
  email!: string;

  @OptionalString()
  name?: string | null;

  @OptionalString()
  color?: string | null;

  @IsEnum(Role)
  role!: Role;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @OptionalDate()
  disabledAt?: Date | null;

  @OptionalDate()
  deletedAt?: Date | null;

  @IsOptional()
  settings?: Prisma.JsonValue | null;

  @IsOptional()
  @StringArray()
  photoIds?: string[];

  @IsOptional()
  @StringArray()
  albumIds?: string[];

  @IsOptional()
  @StringArray()
  ownerGroupIds?: string[];

  @IsOptional()
  @StringArray()
  memberGroupIds?: string[];
}
