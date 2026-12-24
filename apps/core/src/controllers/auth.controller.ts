import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { LoginRequest, RefreshRequest, type TokenPayload } from '@repo/shared/server';
import { Auth } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { AuthService } from '@/services/auth.service';
import { SetupService } from '@/services/setup.service';

@UseGuards(ThrottlerGuard)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly setupService: SetupService
  ) {}

  @Auth('public')
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() loginDto: LoginRequest, @Headers('user-agent') deviceLabel?: string) {
    this.setupService.assertAuthenticationAllowed();
    return this.authService.login(loginDto, deviceLabel);
  }

  @Auth('public')
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshRequest) {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  logout(@User() user: TokenPayload) {
    return this.authService.logout(user);
  }

  @Get('sessions')
  sessions(@User() user: TokenPayload) {
    return this.authService.listSessions(user);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeSession(@Param('id') id: string, @User() user: TokenPayload) {
    return this.authService.revokeSession(id, user);
  }
}
