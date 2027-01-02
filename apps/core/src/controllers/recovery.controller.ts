import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { serverWideRoles } from '@repo/shared/common';
import {
  ApproveRecoveryRequest,
  PrepareRecoveryRequest,
  RecoveryDetailsRequest,
  RecoverySelection,
  StartRecoveryRequest,
  type TokenPayload,
} from '@repo/shared/server';
import type { Request, Response } from 'express';
import { Auth, Roles } from '@/decorators/auth.decorator';
import { User } from '@/decorators/user.decorator';
import { RecoverySource } from '@/services/recovery-source.service';
import { RecoveryService } from '@/services/recovery.service';

@Controller('recovery')
export class RecoveryController {
  constructor(
    private readonly target: RecoveryService,
    private readonly source: RecoverySource
  ) {}

  @Get()
  @Roles('owner')
  status() {
    return this.target.status();
  }

  @Get('dates/:id')
  @Roles(...serverWideRoles)
  dates(@Param('id') id: string) {
    return this.source.dates(id);
  }

  @Get('drive/dates')
  @Roles('owner')
  driveDates() {
    return this.target.driveDates();
  }

  @Post('drive/details')
  @Roles('owner')
  driveDetails(@Body() dto: RecoveryDetailsRequest) {
    return this.target.driveDetails(dto);
  }

  @Post('drive/start')
  @Roles('owner')
  startDrive(@Body() dto: RecoverySelection, @User() owner: TokenPayload) {
    return this.target.startDrive(dto, owner);
  }

  @Post('details')
  @Roles(...serverWideRoles)
  details(@Body() dto: RecoveryDetailsRequest) {
    return this.source.details(dto);
  }

  @Post('prepare')
  @Roles('owner')
  prepare(@Body() dto: PrepareRecoveryRequest, @User() owner: TokenPayload) {
    return this.target.prepare(dto, owner);
  }

  @Post('approve')
  @Roles(...serverWideRoles)
  approve(@Body() dto: ApproveRecoveryRequest) {
    return this.source.approve(dto);
  }

  @Post(':id/start')
  @Roles('owner')
  start(@Param('id') id: string, @Body() dto: StartRecoveryRequest, @User() owner: TokenPayload) {
    return this.target.start(id, dto.publicKey, owner);
  }

  @Post(':id/import')
  @Roles('owner')
  importLibrary(@Param('id') id: string) {
    return this.target.importLibrary(id);
  }

  @Post(':id/retry')
  @Roles('owner')
  retry(@Param('id') id: string) {
    return this.target.retry(id);
  }

  @Post(':id/cancel')
  @Roles('owner')
  cancel(@Param('id') id: string) {
    return this.target.cancel(id);
  }

  @Post('peer')
  @Auth('public')
  peer(@Req() req: Request, @Res() res: Response) {
    return this.source.peer(req, res);
  }
}
