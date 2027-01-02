import { existsSync } from 'node:fs';
import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { LoggerMiddleware } from './common/logger.middleware';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RecoveryController } from './controllers/recovery.controller';
import { DriveController } from './controllers/drive.controller';
import { DriveService } from './services/drive.service';
import { DriveMount } from './common/drive-mount';
import { RecoveryService } from './services/recovery.service';
import { RecoverySource } from './services/recovery-source.service';
import { RecoveryGate } from './services/recovery-gate';
import { AuthGuard } from './guards/auth.guard';
import { AlbumController } from './controllers/album.controller';
import { GalleryController } from './controllers/gallery.controller';
import { GalleryTransferController } from './controllers/gallery-transfer.controller';
import { GalleryTransferService } from './services/gallery-transfer.service';
import { DeviceMediaController } from './controllers/device-media.controller';
import { ShelvesController } from './controllers/shelves.controller';
import { GuestSharesController, SharesController } from './controllers/shares.controller';
import { SharesService } from './services/shares.service';
import { TrashController } from './controllers/trash.controller';
import { TrashService } from './services/trash.service';
import { NotesController } from './controllers/notes.controller';
import { NotificationsController } from './controllers/notifications.controller';
import { NotificationsService } from './services/notifications.service';
import { MediaController } from './controllers/media.controller';
import { AuthController } from './controllers/auth.controller';
import { SetupController } from './controllers/setup.controller';
import { BackupsController } from './controllers/backups.controller';
import { FilesController } from './controllers/files.controller';
import { FileTransferController } from './controllers/file-transfer.controller';
import { FileTransferService } from './services/file-transfer.service';
import { UsersController } from './controllers/users.controller';
import { SettingsController } from './controllers/settings.controller';
import { ServerController } from './controllers/server.controller';
import { HealthController } from './controllers/health.controller';
import { AuthService } from './services/auth.service';
import { AlbumService } from './services/album.service';
import { BackupsService } from './services/backups.service';
import { BackupRunner } from './services/backup-runner.service';
import { BackupSpaceService } from './services/backup-space.service';
import { BackupStorageService } from './services/backup-storage.service';
import { FilesService } from './services/files.service';
import { FileStorageService } from './services/file-storage.service';
import { GalleryService } from './services/gallery.service';
import { GalleryPurgeService } from './services/gallery-purge.service';
import { DeviceMediaService } from './services/device-media.service';
import { DeviceMediaDerivativesService } from './services/device-media-derivatives.service';
import { DeviceMediaUploadService } from './services/device-media-upload.service';
import { ShelfAccessService } from './services/shelf-access.service';
import { ShelvesService } from './services/shelves.service';
import { NotesService } from './services/notes.service';
import { MediaDerivativesService } from './services/media-derivatives.service';
import { MediaJobsService } from './services/media-jobs.service';
import { MediaService } from './services/media.service';
import { UsersService } from './services/users.service';
import { SetupService } from './services/setup.service';
import { SettingsService } from './services/settings.service';
import { PrismaService } from './common/prisma.service';
import { environment, validateEnvironment } from './common/env.validation';
import { checkStorageRoots } from './common/file-scope';

if (existsSync('.env')) process.loadEnvFile();
validateEnvironment(process.env);
checkStorageRoots();

@Module({
  imports: [
    JwtModule.register({
      secret: environment.jwtSecret,
      signOptions: { expiresIn: '30m' },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }]),
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    RecoveryGate,
    { provide: APP_INTERCEPTOR, useExisting: RecoveryGate },
    RecoveryService,
    DriveMount,
    DriveService,
    RecoverySource,
    PrismaService,
    MediaService,
    MediaDerivativesService,
    MediaJobsService,
    AlbumService,
    AuthService,
    BackupsService,
    BackupRunner,
    BackupSpaceService,
    BackupStorageService,
    FilesService,
    FileTransferService,
    FileStorageService,
    GalleryService,
    GalleryPurgeService,
    GalleryTransferService,
    DeviceMediaService,
    DeviceMediaDerivativesService,
    DeviceMediaUploadService,
    ShelfAccessService,
    ShelvesService,
    SharesService,
    NotesService,
    NotificationsService,
    TrashService,
    SetupService,
    SettingsService,
    UsersService,
  ],
  controllers: [
    AlbumController,
    AuthController,
    BackupsController,
    RecoveryController,
    DriveController,
    FilesController,
    FileTransferController,
    GalleryController,
    GalleryTransferController,
    DeviceMediaController,
    ShelvesController,
    SharesController,
    GuestSharesController,
    HealthController,
    NotesController,
    NotificationsController,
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
