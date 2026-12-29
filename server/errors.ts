import type { Reaction } from '../shared/models.ts'

export class HttpError extends Error {
  statusCode: number
  code: string
  existing?: Reaction

  constructor(status: number, code: string, message: string, existing?: Reaction) {
    super(message)
    this.statusCode = status
    this.code = code
    this.existing = existing
  }
}

export function notFound() {
  return new HttpError(404, 'not_found', 'Ничего не найдено.')
}
