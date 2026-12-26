import { FILENAME_SEGMENT } from '../constants/files';
import { SHA256_HEX } from '../constants/common';
import type { ApiMessageKey } from '../constants/api';
import { ArrayMaxSize, ArrayMinSize, IsInt, IsOptional, IsString, Length, Max, Matches, Min } from 'class-validator';
import {
  NestedArray,
  NonNegativeInt,
  OptionalBoolean,
  OptionalDate,
  OptionalString,
  OriginalValue,
  OptionalConflict,
} from './validation';
import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  DEVICE_MEDIA_COMPONENT_MAX,
  DEVICE_MEDIA_FILENAME_MAX,
  DEVICE_MEDIA_ROLE,
  type DeviceMediaPlacementStatus,
  type DeviceMediaResolvedStatus,
  type DeviceMediaUploadSessionStatus,
} from '../constants/device-media';
import type { UploadConflict } from './files.dto';

export class DeviceMediaManifestComponent {
  @IsString()
  @Matches(DEVICE_MEDIA_ROLE)
  role!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;
}

class DeviceMediaAssetId {
  @IsString()
  @Length(1, 256)
  sourceId!: string;

  @IsString()
  @Length(1, 256)
  assetId!: string;
}

export class DeviceMediaAssetCheckRequest extends DeviceMediaAssetId {
  @NestedArray(() => DeviceMediaManifestComponent)
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_COMPONENT_MAX)
  components!: DeviceMediaManifestComponent[];
}

export class DeviceMediaHashCheckRequest {
  @IsString()
  @Length(1, 128)
  installationId!: string;

  @NestedArray(() => DeviceMediaAssetCheckRequest)
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_CHECK_BATCH_MAX)
  assets!: DeviceMediaAssetCheckRequest[];
}

interface DeviceMediaMatch {
  mediaId?: string;
  shelfId?: string;
  contentVersion?: string;
}

export interface DeviceMediaHashCheckResult extends DeviceMediaAssetId, DeviceMediaMatch {
  // Display only. The top-level status and match still describe Personal.
  movedTo?: Required<DeviceMediaMatch>;
  creationKey?: string;
  status: DeviceMediaResolvedStatus;
  verifiedComponents: number;
  requiredComponents: number;
  receiptId?: string;
}

export interface DeviceMediaHashCheckResponse {
  personalShelfId: string;
  results: DeviceMediaHashCheckResult[];
}

class DeviceMediaUploadComponentRequest extends DeviceMediaManifestComponent {
  @IsString()
  @Length(1, DEVICE_MEDIA_FILENAME_MAX)
  @Matches(FILENAME_SEGMENT)
  filename!: string;

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  size!: number;

  @OptionalDate()
  modifiedAt?: Date;
}

export class DeviceMediaUploadStartRequest extends DeviceMediaAssetId {
  @IsString()
  @Length(1, 128)
  clientUploadId!: string;

  @IsString()
  @Length(1, 128)
  installationId!: string;

  @NestedArray(() => DeviceMediaUploadComponentRequest)
  @ArrayMinSize(1)
  @ArrayMaxSize(DEVICE_MEDIA_COMPONENT_MAX)
  components!: DeviceMediaUploadComponentRequest[];

  @OptionalDate()
  capturedAt?: Date;

  @OptionalString()
  albumId?: string;

  @OptionalBoolean()
  @OriginalValue()
  allowDeletionOverride?: boolean;
}

export class DeviceMediaUploadChunkRequest {
  @NonNegativeInt()
  offset!: number;
}

export class DeviceMediaUploadFinalizeRequest {
  // Opaque run and version identity for accounting only. Never evidence of a match.
  @IsOptional()
  @Matches(SHA256_HEX)
  creationKey?: string;

  @OptionalConflict()
  conflict?: UploadConflict;

  @OptionalString()
  collisionVersion?: string;
}

interface DeviceMediaUploadCollisionResponse {
  mediaId: string;
  name: string;
  suggestedName: string;
  version: string;
  canReplace: boolean;
}

interface DeviceMediaUploadComponentResponse {
  id: string;
  position: number;
  role: string;
  filename: string;
  size: number;
  bytesReceived: number;
}

export interface DeviceMediaUploadSessionResponse {
  id: string;
  status: DeviceMediaUploadSessionStatus;
  components: DeviceMediaUploadComponentResponse[];
  expiresAt: Date;
}

export interface DeviceMediaUploadResult extends DeviceMediaMatch {
  // A committed response with null reused content or has no automatic run.
  creationKey?: string | null;
  receiptId?: string;
  placement?: DeviceMediaPlacementStatus;
}

export interface DeviceMediaUploadStartResponse extends DeviceMediaUploadResult {
  outcome: 'upload' | 'blocked' | 'committed' | 'skipped';
  session?: DeviceMediaUploadSessionResponse;
  errorKey?: ApiMessageKey;
}

export interface DeviceMediaUploadChunkResponse {
  componentId: string;
  bytesReceived: number;
  chunkSize: number;
}

export interface DeviceMediaUploadFinalizeResponse extends DeviceMediaUploadResult {
  outcome: 'committed' | 'collision' | 'skipped';
  collision?: DeviceMediaUploadCollisionResponse;
}
