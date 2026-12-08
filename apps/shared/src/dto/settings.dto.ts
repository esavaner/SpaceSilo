import { IsInt, IsNotEmpty, IsString, Matches, Max, Min, ValidateIf } from 'class-validator';

export class UpdateSettingsRequest {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  serverName?: string;
}

export class SettingsResponse {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxUploadSize!: number;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  serverName!: string;
}
