import { IsInt, Matches, Max, Min, ValidateIf } from 'class-validator';
import { NonEmptyString } from './validation';

export class UpdateSettingsRequest {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;

  @ValidateIf((_object, value) => value !== undefined)
  @NonEmptyString()
  @Matches(/\S/)
  serverName?: string;
}

export class SettingsResponse {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;

  @NonEmptyString()
  @Matches(/\S/)
  serverName!: string;
}
