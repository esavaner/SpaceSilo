import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  DEVICE_MEDIA_COMPONENT_MAX,
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  deviceMediaPlacementStatuses,
  deviceMediaResolvedStatuses,
  deviceMediaUploadSessionStatuses,
  type DeviceMediaPlacementStatus,
  type DeviceMediaResolvedStatus,
  type DeviceMediaUploadSessionStatus,
} from '../constants/device-media';
import type { UploadConflict } from './files.dto';

export class DeviceMediaManifestComponent {
  @IsString()
  @Length(1, 64)
  @Matches(/^[a-z0-9][a-z0-9_.:-]*$/)
  role!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;
}

export class DeviceMediaAssetCheckRequest {
  @IsString()
  @Length(1, 256)
  sourceId!: string;

  @IsString()
  @Length(1, 256)
  assetId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_COMPONENT_MAX)
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaManifestComponent)
  components!: DeviceMediaManifestComponent[];
}

export class DeviceMediaHashCheckRequest {
  @IsString()
  @Length(1, 128)
  installationId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_CHECK_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaAssetCheckRequest)
  assets!: DeviceMediaAssetCheckRequest[];
}

export class DeviceMediaHashCheckResult {
  @IsString()
  sourceId!: string;

  @IsString()
  assetId!: string;

  @IsIn(deviceMediaResolvedStatuses)
  status!: DeviceMediaResolvedStatus;

  @IsInt()
  @Min(0)
  verifiedComponents!: number;

  @IsInt()
  @Min(1)
  requiredComponents!: number;

  @IsOptional()
  @IsString()
  receiptId?: string;

  @IsOptional()
  @IsString()
  mediaId?: string;
}

export class DeviceMediaHashCheckResponse {
  @IsString()
  personalGroupId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaHashCheckResult)
  results!: DeviceMediaHashCheckResult[];
}

export class DeviceMediaReceiptResponse {
  @IsString()
  id!: string;

  @IsString()
  installationId!: string;

  @IsString()
  sourceId!: string;

  @IsString()
  assetId!: string;

  @IsIn(['active', 'trashed', 'purged'])
  state!: 'active' | 'trashed' | 'purged';

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaManifestComponent)
  manifest!: DeviceMediaManifestComponent[];

  @IsOptional()
  @IsString()
  mediaId?: string | null;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;
}

export class DeviceMediaUploadComponentRequest extends DeviceMediaManifestComponent {
  @IsString()
  @Length(1, 255)
  @Matches(/^[^/\\]+$/)
  filename!: string;

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  size!: number;

  @IsOptional()
  @IsDate()
  modifiedAt?: Date;
}

export class DeviceMediaUploadStartRequest {
  @IsString()
  @Length(1, 128)
  clientUploadId!: string;

  @IsString()
  @Length(1, 128)
  installationId!: string;

  @IsString()
  @Length(1, 256)
  sourceId!: string;

  @IsString()
  @Length(1, 256)
  assetId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_COMPONENT_MAX)
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaUploadComponentRequest)
  components!: DeviceMediaUploadComponentRequest[];

  @IsOptional()
  @IsDate()
  capturedAt?: Date;

  @IsOptional()
  @IsString()
  albumId?: string;

  @IsOptional()
  @IsBoolean()
  allowDeletionOverride?: boolean;
}

export class DeviceMediaUploadChunkRequest {
  @IsInt()
  @Min(0)
  offset!: number;
}

export class DeviceMediaUploadFinalizeRequest {
  @IsOptional()
  @IsIn(['rename', 'replace', 'skip'])
  conflict?: UploadConflict;

  @IsOptional()
  @IsString()
  collisionVersion?: string;
}

export class DeviceMediaUploadCollisionResponse {
  @IsString()
  mediaId!: string;

  @IsString()
  name!: string;

  @IsString()
  suggestedName!: string;

  @IsString()
  version!: string;

  @IsBoolean()
  canReplace!: boolean;
}

export class DeviceMediaUploadComponentResponse {
  @IsString()
  id!: string;

  @IsInt()
  @Min(0)
  position!: number;

  @IsString()
  role!: string;

  @IsString()
  filename!: string;

  @IsInt()
  @Min(1)
  size!: number;

  @IsInt()
  @Min(0)
  bytesReceived!: number;
}

export class DeviceMediaUploadSessionResponse {
  @IsString()
  id!: string;

  @IsIn(deviceMediaUploadSessionStatuses)
  status!: DeviceMediaUploadSessionStatus;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeviceMediaUploadComponentResponse)
  components!: DeviceMediaUploadComponentResponse[];

  @IsDate()
  expiresAt!: Date;
}

export class DeviceMediaUploadStartResponse {
  @IsIn(['upload', 'blocked', 'committed', 'skipped'])
  outcome!: 'upload' | 'blocked' | 'committed' | 'skipped';

  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceMediaUploadSessionResponse)
  session?: DeviceMediaUploadSessionResponse;

  @IsOptional()
  @IsString()
  errorKey?: string;

  @IsOptional()
  @IsString()
  mediaId?: string;

  @IsOptional()
  @IsString()
  receiptId?: string;

  @IsOptional()
  @IsIn(deviceMediaPlacementStatuses)
  placement?: DeviceMediaPlacementStatus;
}

export class DeviceMediaUploadChunkResponse {
  @IsString()
  componentId!: string;

  @IsInt()
  @Min(0)
  bytesReceived!: number;

  @IsInt()
  @Min(1)
  @Max(DEVICE_MEDIA_UPLOAD_CHUNK_MAX)
  chunkSize!: number;
}

export class DeviceMediaUploadFinalizeResponse {
  @IsIn(['committed', 'collision', 'skipped'])
  outcome!: 'committed' | 'collision' | 'skipped';

  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceMediaUploadCollisionResponse)
  collision?: DeviceMediaUploadCollisionResponse;

  @IsOptional()
  @IsString()
  mediaId?: string;

  @IsOptional()
  @IsString()
  receiptId?: string;

  @IsOptional()
  @IsIn(deviceMediaPlacementStatuses)
  placement?: DeviceMediaPlacementStatus;
}
