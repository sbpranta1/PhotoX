import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export class ApiError extends HTTPException {
  constructor(public status: ContentfulStatusCode, public code: string, message: string, public extra?: Record<string, unknown>) {
    super(status, { message })
  }
}

/** Throw an API error. A function declaration (not an arrow) so TypeScript narrows types after calling it. */
export function fail(status: ContentfulStatusCode, code: string, message: string, extra?: Record<string, unknown>): never {
  throw new ApiError(status, code, message, extra)
}
export const notFound = (what = 'Resource') => fail(404, 'NOT_FOUND', `${what} not found`)
export const forbidden = (message = 'Forbidden') => fail(403, 'FORBIDDEN', message)
export const badRequest = (message: string, code = 'BAD_REQUEST') => fail(400, code, message)
