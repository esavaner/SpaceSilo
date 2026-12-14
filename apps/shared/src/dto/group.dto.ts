import { Type } from 'class-transformer';
import { IsArray, IsDate, IsEnum, IsOptional, IsString, ValidateNested } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalDate, OptionalString, StringArray } from './validation';

import { GroupAccessLevel } from '../prisma/generated/client';
import { GroupMemberResponse } from './group-member.dto';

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

export class GroupResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @OptionalDate()
  deletedAt?: Date | null;

  @IsString()
  ownerId!: string;

  @OptionalBoolean()
  personal?: boolean | null;

  @OptionalString()
  color?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GroupMemberResponse)
  members?: GroupMemberResponse[];

  @IsOptional()
  @StringArray()
  albumIds?: string[];

  @IsOptional()
  @StringArray()
  photoIds?: string[];
}
