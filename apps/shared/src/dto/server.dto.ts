import { IsBoolean } from 'class-validator';

export class UpdateServerStateRequest {
  @IsBoolean()
  disabled!: boolean;
}

export class ServerStateResponse {
  @IsBoolean()
  disabled!: boolean;
}
