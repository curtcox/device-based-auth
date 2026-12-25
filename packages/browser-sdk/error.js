/** An error carrying the server's machine-readable code. */
export class DBAError extends Error {
  constructor(message, code, details = {}) { super(message); this.code = code; Object.assign(this, details); }
}
