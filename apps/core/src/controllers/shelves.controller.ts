import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { ShelvesService } from '@/services/shelves.service';
import {
  ShelfMemberRequest,
  AddShelfMembersRequest,
  CreateShelfRequest,
  type ShelfInviteResponse,
  type TokenPayload,
  ShelfUserRequest,
  UpdateShelfRequest,
} from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { Roles } from '@/decorators/auth.decorator';

@Controller('shelves')
export class ShelvesController {
  constructor(private readonly shelvesService: ShelvesService) {}

  @Post()
  create(@Body() dto: CreateShelfRequest, @User() user: TokenPayload) {
    return this.shelvesService.create(dto, user);
  }

  @Patch(':id/add_member')
  addMember(@Param('id') id: string, @Body() dto: ShelfMemberRequest, @User() user: TokenPayload) {
    return this.shelvesService.addMembers(id, { members: [dto] }, user);
  }

  @Patch(':id/add_members')
  addMembers(@Param('id') id: string, @Body() dto: AddShelfMembersRequest, @User() user: TokenPayload) {
    return this.shelvesService.addMembers(id, dto, user);
  }

  @Patch(':id/remove_member')
  removeMember(@Param('id') id: string, @Body() dto: ShelfUserRequest, @User() user: TokenPayload) {
    return this.shelvesService.removeMember(id, dto, user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateShelfRequest, @User() user: TokenPayload) {
    return this.shelvesService.update(id, dto, user);
  }

  @Patch(':id/update_member')
  updateMember(@Param('id') id: string, @Body() dto: ShelfMemberRequest, @User() user: TokenPayload) {
    return this.shelvesService.updateMember(id, dto, user);
  }

  @Get()
  findUserShelves(@User() user: TokenPayload) {
    return this.shelvesService.findUserShelves(user);
  }

  @Get('/all')
  @Roles('admin', 'owner')
  findAll(@User() user: TokenPayload) {
    return this.shelvesService.findAll(user);
  }

  @Get('invites')
  findInvites(@User() user: TokenPayload): Promise<ShelfInviteResponse[]> {
    return this.shelvesService.findInvites(user);
  }

  @Post('invites/:inviteId/accept')
  @HttpCode(HttpStatus.OK)
  acceptInvite(@Param('inviteId') inviteId: string, @User() user: TokenPayload) {
    return this.shelvesService.respondToInvite(inviteId, user, 'accepted');
  }

  @Post('invites/:inviteId/decline')
  @HttpCode(HttpStatus.OK)
  declineInvite(@Param('inviteId') inviteId: string, @User() user: TokenPayload) {
    return this.shelvesService.respondToInvite(inviteId, user, 'declined');
  }

  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  leave(@Param('id') id: string, @User() user: TokenPayload) {
    return this.shelvesService.leave(id, user);
  }

  @Post(':id/transfer_ownership')
  @HttpCode(HttpStatus.OK)
  transferOwnership(@Param('id') id: string, @Body() dto: ShelfUserRequest, @User() user: TokenPayload) {
    return this.shelvesService.transferOwnership(id, dto, user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() user: TokenPayload) {
    return this.shelvesService.findOne(id, user);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload) {
    return this.shelvesService.remove(id, user);
  }
}
