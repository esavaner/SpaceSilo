import { IsEnum, IsOptional } from 'class-validator';
import { NestedArray, NonEmptyString, OptionalBoolean, OptionalNonEmptyString, OptionalString } from './validation';

import { GroupAccessLevel, type GroupInviteStatus } from '../prisma/generated/enums';
import type { GroupAccessRequirement } from '../constants/common';
import type { UserResponse } from './user.dto';

class GroupOptions {
  @OptionalBoolean()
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
  personal?: boolean | null;
  color?: string | null;
  members: GroupMemberResponse[];
  albumIds?: string[];
  photoIds?: string[];
}

export type GroupListResponse = Pick<GroupResponse, 'id' | 'name' | 'ownerId' | 'personal' | 'color'> & {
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
  group: Pick<GroupResponse, 'id' | 'name' | 'ownerId' | 'color' | 'personal'>;
  inviter: GroupUser;
}
