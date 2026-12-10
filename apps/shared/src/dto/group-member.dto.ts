import { IsDate, IsEnum, IsString } from 'class-validator';

import { GroupAccessLevel } from '../prisma/generated/client';

/* ------------------------- Responses ------------------------- */

export class GroupMemberResponse {
  @IsString()
  groupId!: string;

  @IsString()
  userId!: string;

  @IsEnum(GroupAccessLevel)
  access!: GroupAccessLevel;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;
}
