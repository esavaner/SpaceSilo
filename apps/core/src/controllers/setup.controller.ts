import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { SetupRequest } from '@repo/shared/server';
import { Auth, AuthType } from '@/decorators/auth.decorator';
import { SetupService } from '@/services/setup.service';

@Auth(AuthType.None)
@UseGuards(ThrottlerGuard)
@Controller('setup')
export class SetupController {
  constructor(private readonly setupService: SetupService) {}

  @Post()
  setup(
    @Body() dto: SetupRequest,
    @Headers('origin') origin?: string,
    @Headers('host') host?: string,
    @Headers('user-agent') deviceLabel?: string
  ) {
    this.setupService.assertSameOrigin(origin, host);
    return this.setupService.complete(dto, deviceLabel);
  }
}
