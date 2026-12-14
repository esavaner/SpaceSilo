import { IsBoolean, Matches } from 'class-validator';
import { NonEmptyString } from './validation';

export class UpdateServerStateRequest {
  @IsBoolean()
  disabled!: boolean;
}

export class ServerStateResponse {
  @IsBoolean()
  disabled!: boolean;

  @NonEmptyString()
  @Matches(/\S/)
  serverName!: string;
}
