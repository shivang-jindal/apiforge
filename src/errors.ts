/**
 * Error type shared by the CLI and the server: carries the process exit code
 * so the top-level handler never has to guess.
 */
export class AppError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "AppError";
    this.exitCode = exitCode;
  }
}

/** A malformed invocation: bad flag, missing argument, unknown command. */
export class UsageError extends AppError {
  constructor(message: string) {
    super(message, 2);
    this.name = "UsageError";
  }
}
