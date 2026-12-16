import { Type } from 'class-transformer';
import { IsArray, IsEnum, IsOptional, ValidateNested } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalString } from './validation';

import { GroupAccessLevel, type GroupInviteStatus } from '../prisma/generated/enums';
import type { UserResponse } from './user.dto';

/* ------------------------- Requests -------------------------- */

export class CreateGroupRequest {
  @OptionalString()
  id?: string;

  @NonEmptyString()
  name!: string;

  @OptionalBoolean()
  personal?: boolean;

  @OptionalString()
  color?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AddGroupMemberRequest)
  members?: AddGroupMemberRequest[];
}

export class UpdateGroupRequest {
  @IsOptional()
  @NonEmptyString()
  name?: string;

  @OptionalBoolean()
  personal?: boolean;

  @OptionalString()
  color?: string;
}

export class AddGroupMemberRequest {
  @NonEmptyString()
  userId!: string;

  @IsOptional()
  @IsEnum(GroupAccessLevel)
  access?: GroupAccessLevel;
}

export class AddGroupMembersRequest {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AddGroupMemberRequest)
  members!: AddGroupMemberRequest[];
}

export class UpdateGroupMemberRequest extends AddGroupMemberRequest {}

export class RemoveGroupMemberRequest {
  @NonEmptyString()
  userId!: string;
}

export class TransferGroupOwnershipRequest extends RemoveGroupMemberRequest {}

/* ------------------------- Responses ------------------------- */

type GroupUser = Pick<UserResponse, 'id' | 'email' | 'name' | 'color'>;

export interface GroupMemberResponse {
  groupId: string;
  userId: string;
  user: GroupUser;
  access: GroupAccessLevel;
  createdAt: Date;
  updatedAt: Date;
}

export interface GroupResponse {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
  ownerId: string;
  personal?: boolean | null;
  color?: string | null;
  members: GroupMemberResponse[];
  albumIds?: string[];
  photoIds?: string[];
}

export interface GroupInviteResponse {
  id: string;
  groupId: string;
  inviteeId: string;
  inviterId: string;
  access: GroupAccessLevel;
  status: GroupInviteStatus;
  createdAt: Date;
  updatedAt: Date;
  group: Pick<GroupResponse, 'id' | 'name' | 'ownerId' | 'color' | 'personal'>;
  inviter: GroupUser;
}
