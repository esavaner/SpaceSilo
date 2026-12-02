import { SetMetadata } from '@nestjs/common';
import { type Role } from '@repo/shared/server';

export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);
