import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  DEVICE_MEDIA_COMPONENT_MAX,
  deviceMediaResolvedStatuses,
  type DeviceMediaResolvedStatus,
} from '../constants/device-media';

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
