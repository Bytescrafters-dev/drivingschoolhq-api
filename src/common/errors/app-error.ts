export type AppErrorKind =
  'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT';

/**
 * Application/domain error with a machine-readable code. Thrown from services,
 * repositories and guards; mapped to HTTP by AppErrorFilter.
 */
export class AppError extends Error {
  constructor(
    readonly kind: AppErrorKind,
    readonly code: string,
    message: string,
    /** Extra machine-readable context returned to the client. Never secrets. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
