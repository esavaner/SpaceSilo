import { IsEmail, IsEnum, IsHexColor, IsIn, IsOptional, IsStrongPassword } from 'class-validator';
import { LoginRequest } from './auth.dto';
import { NonEmptyString, OptionalBoolean, OptionalNonEmptyString, OptionalString } from './validation';

import { type Prisma, Role } from '../prisma/generated/client';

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

export const USER_SEARCH_SELECT = { id: true, email: true, name: true } satisfies Prisma.UserSelect;
export const USER_RESPONSE_SELECT = {
  ...USER_SEARCH_SELECT,
  color: true,
  role: true,
  settings: true,
  syncReviewId: true,
  createdAt: true,
  updatedAt: true,
  disabledAt: true,
  deletedAt: true,
} satisfies Prisma.UserSelect;

export type UserSearchResponse = Prisma.UserGetPayload<{ select: typeof USER_SEARCH_SELECT }>;
export type UserResponse = Prisma.UserGetPayload<{ select: typeof USER_RESPONSE_SELECT }>;
