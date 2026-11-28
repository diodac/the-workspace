export class WorkSpaceError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'WorkSpaceError';
    this.exitCode = exitCode;
  }
}

export function die(message, exitCode = 1) {
  throw new WorkSpaceError(message, exitCode);
}
