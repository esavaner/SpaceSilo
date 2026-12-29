import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  ChangePasswordRequest,
  CreateUserRequest,
  DeleteUserRequest,
  type TokenPayload,
  UpdateProfileRequest,
  UpdateUserRequest,
  type UserResponse,
  type UserSearchResponse,
} from '@repo/shared/server';
import { serverWideRoles } from '@repo/shared/common';
import { Roles } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { UsersService } from '@/services/users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles(...serverWideRoles)
  create(@Body() dto: CreateUserRequest, @User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.create(dto, caller);
  }

  @Get()
  @Roles(...serverWideRoles)
  findAll(): Promise<UserResponse[]> {
    return this.usersService.findAll();
  }

  @Get('search/:query')
  search(@Param('query') query: string): Promise<UserSearchResponse[]> {
    return this.usersService.search(query);
  }

  @Get('me')
  findMe(@User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.findOne(caller.sub, caller);
  }

  @Patch('me')
  updateMe(@Body() dto: UpdateProfileRequest, @User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.updateMe(dto, caller);
  }

  @Post('me/password')
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  changePassword(@Body() dto: ChangePasswordRequest, @User() caller: TokenPayload): Promise<void> {
    return this.usersService.changePassword(dto, caller);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.findOne(id, caller);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateUserRequest, @User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.update(id, dto, caller);
  }

  @Delete(':id')
  @Roles(...serverWideRoles)
  remove(@Param('id') id: string, @Body() dto: DeleteUserRequest, @User() caller: TokenPayload): Promise<UserResponse> {
    return this.usersService.remove(id, dto, caller);
  }
}
