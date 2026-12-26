import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  OptionalNonEmptyString,
  OptionalString,
  OriginalValue,
} from './validation';

import { ShelfAccessLevel, type ShelfInviteStatus } from '../prisma/generated/enums';
import type { ShelfAccessRequirement } from '../constants/common';
import type { UserResponse } from './user.dto';

class ShelfOptions {
  @IfProvided()
  @OriginalValue()
  @IsBoolean()
  personal?: boolean;

  @OptionalString()
  color?: string;
}

export class CreateShelfRequest extends ShelfOptions {
  @OptionalString()
  id?: string;

  @NonEmptyString()
  name!: string;

  @IsOptional()
  @NestedArray(() => ShelfMemberRequest)
  members?: ShelfMemberRequest[];
}

export class UpdateShelfRequest extends ShelfOptions {
  @OptionalNonEmptyString()
  name?: string;
}

export class ShelfUserRequest {
  @NonEmptyString()
  userId!: string;
}

export class ShelfMemberRequest extends ShelfUserRequest {
  @IsOptional()
  @IsEnum(ShelfAccessLevel)
  access?: ShelfAccessLevel;
}

export class AddShelfMembersRequest {
  @NestedArray(() => ShelfMemberRequest)
  members!: ShelfMemberRequest[];
}

type ShelfUser = Pick<UserResponse, 'id' | 'email' | 'name' | 'color'>;

export interface ShelfMemberResponse {
  shelfId: string;
  userId: string;
  user: ShelfUser;
  access: ShelfAccessLevel;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShelfResponse {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
  ownerId: string;
  personal: boolean;
  color?: string | null;
  members: ShelfMemberResponse[];
}

type ShelfSummary = Pick<ShelfResponse, 'id' | 'name' | 'ownerId' | 'personal' | 'color'>;

export type ShelfListResponse = ShelfSummary & {
  access: ShelfAccessRequirement;
  memberCount: number;
};

export interface ShelfInviteResponse {
  id: string;
  shelfId: string;
  inviteeId: string;
  inviterId: string;
  access: ShelfAccessLevel;
  status: ShelfInviteStatus;
  createdAt: Date;
  updatedAt: Date;
  shelf: ShelfSummary;
  inviter: ShelfUser;
}
