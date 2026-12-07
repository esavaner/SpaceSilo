import { IsInt, Max, Min } from 'class-validator';

export class UpdateSettingsRequest {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;
}

export class SettingsResponse {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;
}
