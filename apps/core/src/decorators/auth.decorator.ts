import { SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@repo/shared/server';

// Routes require a bearer token unless explicitly marked otherwise.
export const Auth = Reflector.createDecorator<'public' | 'bearer-or-viewer'>();
export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);
