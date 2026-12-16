import type { StorageUsage } from './files.dto';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, Matches, Max, Min } from 'class-validator';
import { MAX_DERIVATIVE_SIZE, mediaJobActions, type MediaJobAction } from '../constants/gallery';
import { NonEmptyString } from './validation';

export class MediaSettings {
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  previewsEnabled!: boolean;

  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsInt()
  @Min(1)
  @Max(MAX_DERIVATIVE_SIZE)
  thumbnailMaxSize!: number;

  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsInt()
  @Min(1)
  @Max(MAX_DERIVATIVE_SIZE)
  previewMaxSize!: number;
}

export class StartMediaJobRequest {
  @IsIn(mediaJobActions)
  action!: MediaJobAction;
}

export type MediaJob = {
  id: string;
  action: MediaJobAction;
  status: 'running' | 'completed' | 'failed';
  processed: number;
  total: number;
  failed: number;
};

export type MediaJobResponse = { job: MediaJob | null };

export type MediaStorageStats = Record<'originals' | 'thumbnails' | 'previews', StorageUsage>;

export class UpdateSettingsRequest extends MediaSettings {
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;

  @NonEmptyString()
  @Matches(/\S/)
  serverName!: string;
}

export type SettingsResponse = UpdateSettingsRequest;
