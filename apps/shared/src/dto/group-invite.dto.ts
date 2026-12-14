import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsString, ValidateNested } from 'class-validator';
import { OptionalBoolean, OptionalString } from './validation';

import { GroupAccessLevel, GroupInviteStatus } from '../prisma/generated/client';

export class GroupInviteUserResponse {
  @IsString()
  id!: string;

  @IsString()
  email!: string;

  @OptionalString()
  name?: string | null;

  @OptionalString()
  color?: string | null;
}

export class GroupInviteGroupResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @IsString()
  ownerId!: string;

  @OptionalString()
  color?: string | null;

  @OptionalBoolean()
  personal?: boolean | null;
}

export class GroupInviteResponse {
  @IsString()
  id!: string;

  @IsString()
  groupId!: string;

  @IsString()
  inviteeId!: string;

  @IsString()
  inviterId!: string;

  @IsEnum(GroupAccessLevel)
  access!: GroupAccessLevel;

  @IsEnum(GroupInviteStatus)
  status!: GroupInviteStatus;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @ValidateNested()
  @Type(() => GroupInviteGroupResponse)
  group!: GroupInviteGroupResponse;

  @ValidateNested()
  @Type(() => GroupInviteUserResponse)
  inviter!: GroupInviteUserResponse;
}
