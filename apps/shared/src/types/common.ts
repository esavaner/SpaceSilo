import type { ApiMessage } from '../constants/api';

export type ApiErrorResponse = ApiMessage & {
  statusCode: number;
  timestamp: string;
  path: string;
};
