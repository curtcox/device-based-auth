/** The input-schema and annotation shorthand the MCP tool tables share (api/mcp.js, list-mcp.js). */
export const object = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const string = { type: 'string' };
// Annotation hints (task B17 VX8), all four explicit: every AI client reads them to decide what
// needs the user's confirmation. Nothing here reaches outside the four first-party sites.
export const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const write = (destructive, idempotent) => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: false });
