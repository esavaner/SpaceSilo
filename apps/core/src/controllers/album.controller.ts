import { ALBUM_PATH } from '@repo/shared/common';
import { User } from '@/decorators/user.decorator';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  PhotoSelectionRequest,
  CreateAlbumRequest,
  MediaBulkScopeRequest,
  DeleteAlbumRequest,
  FindAlbumsRequest,
  SearchAlbumsRequest,
  SyncAlbumMembershipRequest,
  type TokenPayload,
  UpdateAlbumRequest,
} from '@repo/shared/server';
import { AlbumService } from '@/services/album.service';

@Controller(ALBUM_PATH)
export class AlbumController {
  constructor(private readonly albumService: AlbumService) {}

  @Post()
  create(@Body() createAlbumDto: CreateAlbumRequest, @User() user: TokenPayload) {
    return this.albumService.create(createAlbumDto, user);
  }

  @Post(':id/photos')
  addPhotos(@Param('id') id: string, @Body() dto: PhotoSelectionRequest, @User() user: TokenPayload) {
    return this.albumService.changePhotos(id, dto.photoIds, 'connect', user);
  }

  @Post(':id/sync-membership')
  syncMembership(@Param('id') id: string, @Body() dto: SyncAlbumMembershipRequest, @User() user: TokenPayload) {
    return this.albumService.syncMembership(id, dto.photoIds, user);
  }

  @Delete(':id/photos')
  removePhotos(@Param('id') id: string, @Body() dto: PhotoSelectionRequest, @User() user: TokenPayload) {
    return this.albumService.changePhotos(id, dto.photoIds, 'disconnect', user);
  }

  @Get()
  findAll(@Query() query: FindAlbumsRequest, @User() user: TokenPayload) {
    return this.albumService.findAll(query, user);
  }

  @Get('search')
  search(@Query() query: SearchAlbumsRequest, @User() user: TokenPayload) {
    return this.albumService.search(query, user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() user: TokenPayload) {
    return this.albumService.findOne(id, user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() updateAlbumDto: UpdateAlbumRequest, @User() user: TokenPayload) {
    return this.albumService.update(id, updateAlbumDto, user);
  }

  @Patch(':id/restore')
  restore(@Param('id') id: string, @User() user: TokenPayload) {
    return this.albumService.restore(id, user);
  }

  @Delete('trash')
  removeAllTrashed(@Body() dto: MediaBulkScopeRequest, @User() user: TokenPayload) {
    return this.albumService.removeAllTrashed(user, dto?.groupIds);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Body() dto: DeleteAlbumRequest, @User() user: TokenPayload) {
    return this.albumService.remove(id, dto, user);
  }
}
