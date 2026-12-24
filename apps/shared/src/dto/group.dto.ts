import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  OptionalNonEmptyString,
  OptionalString,
  OriginalValue,
} from './validation';

import { GroupAccessLevel, type GroupInviteStatus } from '../prisma/generated/enums';
import type { GroupAccessRequirement } from '../constants/common';
import type { UserResponse } from './user.dto';

class GroupOptions {
  @IfProvided()
  @OriginalValue()
  @IsBoolean()
  personal?: boolean;

  @OptionalString()
  color?: string;
}

export class CreateGroupRequest extends GroupOptions {
  @OptionalString()
  id?: string;

  @NonEmptyString()
  name!: string;

  @IsOptional()
  @NestedArray(() => GroupMemberRequest)
  members?: GroupMemberRequest[];
}

export class UpdateGroupRequest extends GroupOptions {
  @OptionalNonEmptyString()
  name?: string;
}

export class GroupUserRequest {
  @NonEmptyString()
  userId!: string;
}

export class GroupMemberRequest extends GroupUserRequest {
  @IsOptional()
  @IsEnum(GroupAccessLevel)
  access?: GroupAccessLevel;
}

export class AddGroupMembersRequest {
  @NestedArray(() => GroupMemberRequest)
  members!: GroupMemberRequest[];
}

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
  personal: boolean;
  color?: string | null;
  members: GroupMemberResponse[];
}

type GroupSummary = Pick<GroupResponse, 'id' | 'name' | 'ownerId' | 'personal' | 'color'>;

export type GroupListResponse = GroupSummary & {
  access: GroupAccessRequirement;
  memberCount: number;
};

export interface GroupInviteResponse {
  id: string;
  groupId: string;
  inviteeId: string;
  inviterId: string;
  access: GroupAccessLevel;
  status: GroupInviteStatus;
  createdAt: Date;
  updatedAt: Date;
  group: GroupSummary;
  inviter: GroupUser;
}
