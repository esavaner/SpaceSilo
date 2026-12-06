import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  CopyFileRequest,
  CreateFileRequest,
  CreateFolderRequest,
  DownloadFileRequest,
  FileActionResponse,
  FileInfoResponse,
  FileResponse,
  FindAllFilesRequest,
  FindFileRequest,
  MoveFileRequest,
  RemoveFileRequest,
  FileSearchResponse,
  SearchFilesRequest,
  ViewerDownloadFileRequest,
} from '@repo/shared/server';
import { FileInterceptor } from '@nestjs/platform-express';
import { FilesService } from '@/services/files.service';
import { type TokenPayload } from '@repo/shared/server';
import { User } from '@/decorators/user.decorator';
import type { Response } from 'express';
import { Auth, AuthType } from '@/decorators/auth.decorator';

@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateFileRequest,
    @User() user: TokenPayload
  ): Promise<FileActionResponse> {
    const result = await this.filesService.createFile(dto, file, user);
    return result;
  }

  @Post('/folder')
  async createFolder(@Body() dto: CreateFolderRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    const result = await this.filesService.createFolder(dto, user);
    return result;
  }

  @Post('/all')
  findAll(@Body() dto: FindAllFilesRequest, @User() user: TokenPayload): Promise<FileResponse[]> {
    return this.filesService.findAll(dto, user);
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
  move(@Body() dto: MoveFileRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    return this.filesService.move(dto, user);
  }

  @Post('/copy')
  copy(@Body() dto: CopyFileRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    return this.filesService.copy(dto, user);
  }

  @Delete()
  remove(@Body() dto: RemoveFileRequest, @User() user: TokenPayload): Promise<FileActionResponse> {
    return this.filesService.remove(dto, user);
  }
}
