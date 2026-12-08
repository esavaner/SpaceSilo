import { IsBoolean, IsNotEmpty, IsString, Matches } from 'class-validator';

export class UpdateServerStateRequest {
  @IsBoolean()
  disabled!: boolean;
}

export class ServerStateResponse {
  @IsBoolean()
  disabled!: boolean;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  serverName!: string;
}
