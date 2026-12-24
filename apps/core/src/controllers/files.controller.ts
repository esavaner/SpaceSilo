import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Req,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ArchiveSelectionRequest,
  MoveOrCopyFileRequest,
  CheckFileRequest,
  CreateEntryRequest,
  DownloadArchiveRequest,
  FileLookupRequest,
  FindAllFilesRequest,
  ReadGalleryChunkRequest,
  FilePathRequest,
  SearchFilesRequest,
  type TokenPayload,
  UploadFileRequest,
  ViewerDownloadFileRequest,
} from '@repo/shared/server';
import { FilesService } from '@/services/files.service';
import { User } from '@/decorators/user.decorator';
import type { Request, Response } from 'express';
import { Auth } from '@/decorators/auth.decorator';
import { FilesUploadInterceptor } from '@/common/files-upload.interceptor';

@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post()
  @UseInterceptors(FilesUploadInterceptor)
  uploadFile(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UploadFileRequest,
    @User() user: TokenPayload
  ) {
    return this.filesService.createFile(dto, file, user);
  }

  @Post('/upload-check')
  checkUpload(@Body() dto: CheckFileRequest, @User() user: TokenPayload) {
    return this.filesService.checkUpload(dto, user);
  }

  @Post('/folder')
  createFolder(@Body() dto: CreateEntryRequest, @User() user: TokenPayload) {
    return this.filesService.createFolder(dto, user);
  }

  @Post('/all')
  findAll(@Body() dto: FindAllFilesRequest, @User() user: TokenPayload) {
    return this.filesService.findAll(dto, user);
  }

  @Get('/storage')
  storage(@User() user: TokenPayload) {
    return this.filesService.storage(user);
  }

  @Post('/storage')
  refreshStorage(@User() user: TokenPayload) {
    return this.filesService.refreshStorage(user);
  }

  @Get('/search')
  search(@Query() dto: SearchFilesRequest, @User() user: TokenPayload, @Req() request: Request) {
    return this.filesService.search(dto, user, request.signal);
  }

  @Get()
  find(@Query() dto: FileLookupRequest, @User() user: TokenPayload) {
    return this.filesService.findFile(dto, user);
  }

  @Get('/info')
  findInfo(@Query() dto: FileLookupRequest, @User() user: TokenPayload) {
    return this.filesService.findInfo(dto, user);
  }

  @Post('/archive')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  archive(@Body() dto: DownloadArchiveRequest, @User() user: TokenPayload, @Req() request: Request) {
    return this.filesService.archive(dto, user, request.signal);
  }

  @Post('/archive/originals')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  archiveOriginals(@Body() dto: ArchiveSelectionRequest, @User() user: TokenPayload) {
    return this.filesService.archiveOriginals(dto, user);
  }

  @Post('/archive/read')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  readArchiveChunk(@Body() dto: ReadGalleryChunkRequest, @User() user: TokenPayload) {
    return this.filesService.readArchiveChunk(dto, user);
  }

  @Get('/download')
  @Auth('bearer-or-viewer')
  download(
    @Query() dto: ViewerDownloadFileRequest,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response,
    @Headers('range') range?: string
  ) {
    return this.filesService.download(dto, user, response, range);
  }

  @Post('/viewer-token')
  createViewerToken(@Body() dto: FileLookupRequest, @User() user: TokenPayload) {
    return this.filesService.findFile(dto, user, true);
  }

  @Patch()
  move(@Body() dto: MoveOrCopyFileRequest, @User() user: TokenPayload) {
    return this.filesService.transfer(dto, user, 'move');
  }

  @Post('/copy')
  copy(@Body() dto: MoveOrCopyFileRequest, @User() user: TokenPayload) {
    return this.filesService.transfer(dto, user, 'copy');
  }

  @Delete()
  remove(@Body() dto: FilePathRequest, @User() user: TokenPayload) {
    return this.filesService.remove(dto, user);
  }
}
