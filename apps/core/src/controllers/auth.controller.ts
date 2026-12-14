import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { LoginRequest, RefreshRequest, type TokenPayload } from '@repo/shared/server';
import { Auth, AuthType } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { AuthService } from '@/services/auth.service';
import { SetupService } from '@/services/setup.service';

@Auth(AuthType.None)
@UseGuards(ThrottlerGuard)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly setupService: SetupService
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() loginDto: LoginRequest, @Headers('user-agent') deviceLabel?: string) {
    this.setupService.assertAuthenticationAllowed();
    return this.authService.login(loginDto, deviceLabel);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshRequest) {
    return this.authService.refresh(dto);
  }

  @Auth(AuthType.Bearer)
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@User() user: TokenPayload) {
    await this.authService.logout(user);
  }

  @Auth(AuthType.Bearer)
  @Get('sessions')
  sessions(@User() user: TokenPayload) {
    return this.authService.listSessions(user);
  }

  @Auth(AuthType.Bearer)
  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeSession(@Param('id') id: string, @User() user: TokenPayload) {
    await this.authService.revokeSession(id, user);
  }
}
