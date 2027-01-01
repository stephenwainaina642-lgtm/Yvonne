export type AppErrorDetails = Record<string, unknown>;

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: AppErrorDetails;
  readonly expose: boolean;

  constructor(status: number, code: string, message: string, details?: AppErrorDetails, expose = true) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = expose;
  }
}

export const Errors = {
  badRequest: (message = 'Invalid request', details?: AppErrorDetails) =>
    new AppError(400, 'BAD_REQUEST', message, details),
  validation: (message = 'Validation failed', details?: AppErrorDetails) =>
    new AppError(422, 'VALIDATION_ERROR', message, details),
  unauthorized: (message = 'Authentication required') =>
    new AppError(401, 'UNAUTHORIZED', message),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'),
  forbidden: (message = 'You do not have permission to perform this action', details?: AppErrorDetails) =>
    new AppError(403, 'FORBIDDEN', message, details),
  notFound: (resource = 'Resource', code = 'NOT_FOUND') =>
    new AppError(404, code, `${resource} not found`),
  conflict: (message = 'Resource already exists', details?: AppErrorDetails) =>
    new AppError(409, 'CONFLICT', message, details),
  unprocessable: (message: string, code = 'UNPROCESSABLE', details?: AppErrorDetails) =>
    new AppError(422, code, message, details),
  tooManyRequests: (message = 'Too many requests. Please try again later.') =>
    new AppError(429, 'RATE_LIMITED', message),
  notConfigured: (feature: string) =>
    new AppError(503, 'NOT_CONFIGURED', `${feature} is not configured in this environment`, {
      feature,
    }),
  internal: (message = 'An unexpected error occurred') =>
    new AppError(500, 'INTERNAL_ERROR', message, undefined, false),
} as const;

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/** Error codes that represent accounting-domain rule violations (HTTP 422). */
export type AccountingErrorCode =
  | 'UNBALANCED_JOURNAL'
  | 'EMPTY_JOURNAL'
  | 'INVALID_LINE_AMOUNT'
  | 'BOTH_DEBIT_AND_CREDIT'
  | 'ZERO_AMOUNT_LINE'
  | 'PERIOD_CLOSED'
  | 'PERIOD_NOT_FOUND'
  | 'ACCOUNT_NOT_FOUND'
  | 'CURRENCY_MISMATCH'
  | 'DUPLICATE_POSTING'
  | 'IMMUTABLE_ENTRY'
  | 'ALREADY_REVERSED'
  | 'INVALID_REVERSAL'
  | 'INVALID_AMOUNT';
