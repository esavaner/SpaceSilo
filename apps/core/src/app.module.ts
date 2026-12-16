import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { LoggerMiddleware } from './common/logger.middleware';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './guards/auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { ServerAvailabilityGuard } from './guards/server-availability.guard';
import { AlbumController } from './controllers/album.controller';
import { GalleryController } from './controllers/gallery.controller';
import { DeviceMediaController } from './controllers/device-media.controller';
import { GroupsController } from './controllers/groups.controller';
import { TrashController } from './controllers/trash.controller';
import { TrashService } from './services/trash.service';
import { NotesController } from './controllers/notes.controller';
import { MediaController } from './controllers/media.controller';
import { AuthController } from './controllers/auth.controller';
import { SetupController } from './controllers/setup.controller';
import { BackupsController } from './controllers/backups.controller';
import { FilesController } from './controllers/files.controller';
import { UsersController } from './controllers/users.controller';
import { SettingsController } from './controllers/settings.controller';
import { ServerController } from './controllers/server.controller';
import { AuthService } from './services/auth.service';
import { AlbumService } from './services/album.service';
import { BackupsService } from './services/backups.service';
import { FilesService } from './services/files.service';
import { FileStorageService } from './services/file-storage.service';
import { GalleryService } from './services/gallery.service';
import { DeviceMediaService } from './services/device-media.service';
import { DeviceMediaDerivativesService } from './services/device-media-derivatives.service';
import { DeviceMediaUploadService } from './services/device-media-upload.service';
import { GroupAccessService } from './services/group-access.service';
import { GroupsService } from './services/groups.service';
import { NotesService } from './services/notes.service';
import { MediaDerivativesService } from './services/media-derivatives.service';
import { MediaJobsService } from './services/media-jobs.service';
import { MediaService } from './services/media.service';
import { UsersService } from './services/users.service';
import { SetupService } from './services/setup.service';
import { SettingsService } from './services/settings.service';
import { CommonModule } from './common/common.module';
import { validateEnvironment } from './common/env.validation';
import { FilesUploadInterceptor } from './common/files-upload.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnvironment,
    }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET').trim(),
        signOptions: { expiresIn: '30m' },
      }),
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 10,
      },
    ]),
    CommonModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ServerAvailabilityGuard,
    },
    MediaService,
    MediaDerivativesService,
    MediaJobsService,
    AlbumService,
    AuthService,
    BackupsService,
    FilesService,
    FileStorageService,
    FilesUploadInterceptor,
    GalleryService,
    DeviceMediaService,
    DeviceMediaDerivativesService,
    DeviceMediaUploadService,
    GroupAccessService,
    GroupsService,
    NotesService,
    TrashService,
    SetupService,
    SettingsService,
    UsersService,
  ],
  controllers: [
    AlbumController,
    AuthController,
    BackupsController,
    FilesController,
    GalleryController,
    DeviceMediaController,
    GroupsController,
    NotesController,
    TrashController,
    MediaController,
    SetupController,
    ServerController,
    SettingsController,
    UsersController,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware).forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
