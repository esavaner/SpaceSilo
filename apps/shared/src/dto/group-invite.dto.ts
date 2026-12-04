import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEnum, IsOptional, IsString, ValidateNested } from 'class-validator';

import { GroupAccessLevel, GroupInviteStatus } from '../prisma/generated/client';

export class GroupInviteUserResponse {
  @IsString()
  id!: string;

  @IsString()
  email!: string;

  @IsOptional()
  @IsString()
  name?: string | null;

  @IsOptional()
  @IsString()
  color?: string | null;
}

export class GroupInviteGroupResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @IsString()
  ownerId!: string;

  @IsOptional()
  @IsString()
  color?: string | null;

  @IsOptional()
  @IsBoolean()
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
