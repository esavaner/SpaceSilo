import { SetMetadata } from "@nestjs/common";

export enum AuthType {
  Bearer,
  None,
  Viewer,
}

export const Auth = (...authTypes: AuthType[]) =>
  SetMetadata("authType", authTypes);
