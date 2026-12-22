import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { type TokenPayload, TrashActionRequest, TrashPageRequest, TrashRetention } from '@repo/shared/server';
import { Roles } from '@/decorators/roles.decorator';
import { User } from '@/decorators/user.decorator';
import { TrashService } from '@/services/trash.service';

@Controller('trash')
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Get('retention')
  retention(): Promise<TrashRetention> {
    return this.trash.retention();
  }

  @Patch('retention')
  @Roles('owner')
  updateRetention(@Body() request: TrashRetention): Promise<TrashRetention> {
    return this.trash.updateRetention(request);
  }

  @Post('page')
  page(@Body() request: TrashPageRequest, @User() user: TokenPayload) {
    return this.trash.page(request, user);
  }

  @Patch()
  change(@Body() request: TrashActionRequest, @User() user: TokenPayload) {
    return this.trash.change(request, user);
  }
}
