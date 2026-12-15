import { Body, Controller, Patch, Post } from '@nestjs/common';
import { type TokenPayload, TrashActionRequest, TrashPageRequest } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import { TrashService } from '@/services/trash.service';

@Controller('trash')
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Post('page')
  page(@Body() request: TrashPageRequest, @User() user: TokenPayload) {
    return this.trash.page(request, user);
  }

  @Patch()
  change(@Body() request: TrashActionRequest, @User() user: TokenPayload) {
    return this.trash.change(request, user);
  }
}
