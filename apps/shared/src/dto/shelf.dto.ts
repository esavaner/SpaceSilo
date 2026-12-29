import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  OptionalNonEmptyString,
  OptionalString,
  OriginalValue,
} from './validation';

import { ShelfAccessLevel } from '../prisma/generated/enums';
import type { ShelfAccessRequirement } from '../constants/common';
import type { Prisma } from '../prisma/generated/client';
import { USER_SEARCH_SELECT } from './user.dto';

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

const profile = { select: { ...USER_SEARCH_SELECT, color: true } } as const;
export const SHELF_SUMMARY_SELECT = {
  id: true,
  name: true,
  ownerId: true,
  personal: true,
  color: true,
} satisfies Prisma.ShelfSelect;

export const SHELF_INCLUDE = { members: { include: { user: profile } } } satisfies Prisma.ShelfInclude;
export const INVITE_INCLUDE = {
  shelf: { select: SHELF_SUMMARY_SELECT },
  inviter: profile,
} satisfies Prisma.ShelfInviteInclude;

export type ShelfResponse = Prisma.ShelfGetPayload<{ include: typeof SHELF_INCLUDE }>;
export type ShelfMemberResponse = ShelfResponse['members'][number];
export type ShelfInviteResponse = Omit<Prisma.ShelfInviteGetPayload<{ include: typeof INVITE_INCLUDE }>, 'read'>;
export type ShelfListResponse = Prisma.ShelfGetPayload<{ select: typeof SHELF_SUMMARY_SELECT }> & {
  access: ShelfAccessRequirement;
  memberCount: number;
};
