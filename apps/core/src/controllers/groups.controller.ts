import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { GroupsService } from '@/services/groups.service';
import {
  AddGroupMemberRequest,
  AddGroupMembersRequest,
  CreateGroupRequest,
  type GroupInviteResponse,
  type GroupResponse,
  RemoveGroupMemberRequest,
  TransferGroupOwnershipRequest,
  UpdateGroupRequest,
  UpdateGroupMemberRequest,
} from '@repo/shared/server';
import { type TokenPayload } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { Roles } from '@/decorators/roles.decorator';

@Controller('groups')
export class GroupsController {
  constructor(private readonly groupsService: GroupsService) {}

  @Post()
  create(@Body() dto: CreateGroupRequest, @User() user: TokenPayload): Promise<GroupResponse> {
    return this.groupsService.create(dto, user.sub);
  }

  @Patch(':id/add_member')
  addMember(
    @Param('id') id: string,
    @Body() dto: AddGroupMemberRequest,
    @User() user: TokenPayload
  ): Promise<GroupResponse> {
    return this.groupsService.addMember(id, dto, user);
  }

  @Patch(':id/add_members')
  addMembers(
    @Param('id') id: string,
    @Body() dto: AddGroupMembersRequest,
    @User() user: TokenPayload
  ): Promise<GroupResponse> {
    return this.groupsService.addMembers(id, dto, user);
  }

  @Patch(':id/remove_member')
  removeMember(
    @Param('id') id: string,
    @Body() dto: RemoveGroupMemberRequest,
    @User() user: TokenPayload
  ): Promise<GroupResponse> {
    return this.groupsService.removeMember(id, dto, user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateGroupRequest, @User() user: TokenPayload): Promise<GroupResponse> {
    return this.groupsService.update(id, dto, user);
  }

  @Patch(':id/update_member')
  updateMember(
    @Param('id') id: string,
    @Body() dto: UpdateGroupMemberRequest,
    @User() user: TokenPayload
  ): Promise<GroupResponse> {
    return this.groupsService.updateMember(id, dto, user);
  }

  @Get()
  findUserGroups(@User() user: TokenPayload): Promise<GroupResponse[]> {
    return this.groupsService.findUserGroups(user);
  }

  @Get('/all')
  @Roles('admin', 'owner')
  findAll(@User() user: TokenPayload): Promise<GroupResponse[]> {
    return this.groupsService.findAll(user);
  }

  @Get('invites')
  findInvites(@User() user: TokenPayload): Promise<GroupInviteResponse[]> {
    return this.groupsService.findInvites(user);
  }

  @Post('invites/:inviteId/accept')
  @HttpCode(HttpStatus.OK)
  acceptInvite(@Param('inviteId') inviteId: string, @User() user: TokenPayload): Promise<GroupInviteResponse> {
    return this.groupsService.acceptInvite(inviteId, user);
  }

  @Post('invites/:inviteId/decline')
  @HttpCode(HttpStatus.OK)
  declineInvite(@Param('inviteId') inviteId: string, @User() user: TokenPayload): Promise<GroupInviteResponse> {
    return this.groupsService.declineInvite(inviteId, user);
  }

  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  leave(@Param('id') id: string, @User() user: TokenPayload): Promise<GroupResponse> {
    return this.groupsService.leave(id, user);
  }

  @Post(':id/transfer_ownership')
  @HttpCode(HttpStatus.OK)
  transferOwnership(
    @Param('id') id: string,
    @Body() dto: TransferGroupOwnershipRequest,
    @User() user: TokenPayload
  ): Promise<GroupResponse> {
    return this.groupsService.transferOwnership(id, dto, user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() user: TokenPayload): Promise<GroupResponse> {
    return this.groupsService.findOne(id, user);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload): Promise<GroupResponse> {
    return this.groupsService.remove(id, user);
  }
}
