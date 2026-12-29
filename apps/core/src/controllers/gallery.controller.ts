import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { GalleryService } from '@/services/gallery.service';
import { User } from '@/decorators/user.decorator';
import { FindGalleryImagesRequest, GalleryScanRequest, type TokenPayload } from '@repo/shared/server';
import { serverWideRoles } from '@repo/shared/common';
import { Roles } from '@/decorators/auth.decorator';

@Controller('gallery')
export class GalleryController {
  constructor(private readonly galleryService: GalleryService) {}

  @Get()
  findAll(@Query() query: FindGalleryImagesRequest, @User() user: TokenPayload) {
    return this.galleryService.findAll(query, user);
  }

  @Get('timeline')
  timeline(@Query() query: FindGalleryImagesRequest, @User() user: TokenPayload) {
    return this.galleryService.timeline(query, user);
  }

  @Get('stats')
  getStats(@User() user: TokenPayload) {
    return this.galleryService.getStats(user);
  }

  @Get('scan/status')
  @Roles(...serverWideRoles)
  getScanStatus() {
    return this.galleryService.getScanStatus();
  }

  @Post('scan')
  @Roles(...serverWideRoles)
  scan(@Body() dto: GalleryScanRequest, @User() user: TokenPayload) {
    return this.galleryService.scan(user.sub, dto);
  }
}
