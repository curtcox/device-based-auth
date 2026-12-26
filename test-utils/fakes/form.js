/** A form-encoded request body as an object. */
export const form = body => Object.fromEntries(new URLSearchParams(body));
