import {
  IsArray,
  IsBoolean,
  IsDate,
  IsEmail,
  IsEnum,
  IsHexColor,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsStrongPassword,
} from 'class-validator';

import { Prisma, Role } from '../prisma/generated/client';

/* ------------------------- Requests -------------------------- */

export class CreateUserRequest {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  groupId?: string;

  @IsOptional()
  settings?: Prisma.InputJsonValue | null;
}

export class UpdateUserRequest {
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  password?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @IsBoolean()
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
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  @IsHexColor()
  color?: string | null;
}

export class ChangePasswordRequest {
  @IsString()
  @IsNotEmpty()
  currentPassword!: string;

  @IsString()
  @IsNotEmpty()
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

  @IsOptional()
  @IsString()
  name?: string | null;
}

export class UserResponse {
  @IsString()
  id!: string;

  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  name?: string | null;

  @IsOptional()
  @IsString()
  color?: string | null;

  @IsEnum(Role)
  role!: Role;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @IsOptional()
  @IsDate()
  disabledAt?: Date | null;

  @IsOptional()
  @IsDate()
  deletedAt?: Date | null;

  @IsOptional()
  settings?: Prisma.JsonValue | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photoIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  albumIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ownerGroupIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  memberGroupIds?: string[];
}
