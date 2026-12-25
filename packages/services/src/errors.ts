import type { ZodType } from 'zod';

/** An error the user can act on. Everything else is a 500. */
export class AppError extends Error {
  readonly status: number;
  readonly details: string[];

  constructor(status: number, message: string, details: string[] = []) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (message: string, details: string[] = []) => new AppError(400, message, details);
export const notFound = (message: string) => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);

/** Validate the shape of a request body, with one readable line per problem. */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => {
    const path = issue.path.join('.');
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  throw badRequest('Some fields are missing or invalid', details);
}

/**
 * Collects number-parsing problems so the user sees all of them at once
 * instead of fixing one field per attempt.
 */
export class FieldErrors {
  private readonly problems: string[] = [];

  /** Run a parser; record its error against `label` and return undefined. */
  read<T>(label: string, parse: () => T): T | undefined {
    try {
      return parse();
    } catch (error) {
      this.add(label, error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  add(label: string, message: string): void {
    this.problems.push(`${label}: ${message}`);
  }

  get any(): boolean {
    return this.problems.length > 0;
  }

  throwIfAny(): void {
    if (this.any) throw badRequest('Some fields are missing or invalid', [...this.problems]);
  }
}
