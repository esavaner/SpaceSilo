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
  CopyFileRequest,
  CheckFileRequest,
  CreateFolderRequest,
  DownloadArchiveRequest,
  DownloadFileRequest,
  type FileActionResponse,
  type FileTransferResponse,
  type FileEntryResponse,
  type FileInfoResponse,
  type FileUploadCheckResponse,
  type FileUploadResponse,
  type FileResponse,
  FindAllFilesRequest,
  FindFileRequest,
  MoveFileRequest,
  ReadGalleryChunkRequest,
  RemoveFileRequest,
  type FileSearchResponse,
  SearchFilesRequest,
  type TokenPayload,
  UploadFileRequest,
  ViewerDownloadFileRequest,
} from '@repo/shared/server';
import { FilesService } from '@/services/files.service';
import { User } from '@/decorators/user.decorator';
import type { Request, Response } from 'express';
import { Auth, AuthType } from '@/decorators/auth.decorator';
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
  ): Promise<FileUploadResponse> {
    return this.filesService.createFile(dto, file, user);
  }

  @Post('/upload-check')
  checkUpload(@Body() dto: CheckFileRequest, @User() user: TokenPayload): Promise<FileUploadCheckResponse> {
    return this.filesService.checkUpload(dto, user);
  }

  @Post('/folder')
  createFolder(@Body() dto: CreateFolderRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    return this.filesService.createFolder(dto, user);
  }

  @Post('/all')
  findAll(@Body() dto: FindAllFilesRequest, @User() user: TokenPayload): Promise<FileEntryResponse[]> {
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
  search(@Query() dto: SearchFilesRequest, @User() user: TokenPayload): Promise<FileSearchResponse[]> {
    return this.filesService.search(dto, user);
  }

  @Get()
  find(@Query() dto: FindFileRequest, @User() user: TokenPayload): Promise<FileResponse> {
    return this.filesService.findFile(dto, user);
  }

  @Get('/info')
  findInfo(@Query() dto: FindFileRequest, @User() user: TokenPayload): Promise<FileInfoResponse> {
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
  @Auth(AuthType.Bearer, AuthType.Viewer)
  @Header('Cache-Control', 'private, max-age=300')
  download(
    @Query() dto: ViewerDownloadFileRequest,
    @User() user: TokenPayload,
    @Res({ passthrough: true }) response: Response,
    @Headers('range') range?: string
  ) {
    return this.filesService.download(dto, user, response, range);
  }

  @Post('/viewer-token')
  createViewerToken(@Body() dto: DownloadFileRequest, @User() user: TokenPayload) {
    return this.filesService.createViewerToken(dto, user);
  }

  @Patch()
  move(@Body() dto: MoveFileRequest, @User() user: TokenPayload): Promise<FileTransferResponse> {
    return this.filesService.move(dto, user);
  }

  @Post('/copy')
  copy(@Body() dto: CopyFileRequest, @User() user: TokenPayload): Promise<FileTransferResponse> {
    return this.filesService.copy(dto, user);
  }

  @Delete()
  remove(@Body() dto: RemoveFileRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    return this.filesService.remove(dto, user);
  }
}
