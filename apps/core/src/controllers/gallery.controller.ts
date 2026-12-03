import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Err } from '@/common/api-message';
import { GalleryService } from '@/services/gallery.service';
import { User } from '@/decorators/user.decorator';
import { FindGalleryImagesRequest, GalleryScanRequest, type TokenPayload } from '@repo/shared/server';
import { Roles } from '@/decorators/roles.decorator';

const parseOptionalBooleanQuery = (value: unknown) => {
  if (value === undefined) {
    return undefined;
  }

  if (value === true || value === 'true') {
    return true;
  }

  if (value === false || value === 'false') {
    return false;
  }

  throw Err.BadRequest('api.common.fieldMustBeBoolean');
};

@Controller('gallery')
export class GalleryController {
  constructor(private readonly galleryService: GalleryService) {}

  @Get()
  findAll(
    @Query() query: FindGalleryImagesRequest,
    @Query('condensed') condensed: string | undefined,
    @Query('trash') trash: string | undefined,
    @User() user: TokenPayload
  ) {
    return this.galleryService.findAll(
      {
        ...query,
        condensed: parseOptionalBooleanQuery(condensed),
        trash: parseOptionalBooleanQuery(trash),
      },
      user
    );
  }

  @Get('stats')
  getStats(@User() user: TokenPayload) {
    return this.galleryService.getStats(user);
  }

  @Get('scan/status')
  @Roles('admin', 'owner')
  getScanStatus() {
    return this.galleryService.getScanStatus();
  }

  @Post('scan')
  @Roles('admin', 'owner')
  scan(@Body() dto: GalleryScanRequest, @User() user: TokenPayload) {
    return this.galleryService.scan(user, dto);
  }

  @Post('reset-and-scan')
  @Roles('admin', 'owner')
  resetAndScan(@Body() dto: GalleryScanRequest, @User() user: TokenPayload) {
    return this.galleryService.resetAndScan(user, dto);
  }
}
