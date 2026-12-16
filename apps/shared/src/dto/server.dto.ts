import { IsBoolean } from 'class-validator';

export class UpdateServerStateRequest {
  @IsBoolean()
  disabled!: boolean;
}

export interface ServerStateResponse {
  disabled: boolean;
  serverName: string;
}
