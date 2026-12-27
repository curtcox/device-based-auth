/** A stand-in Clerk session token, signed in a minute ago: test verifiers (CLERK_VERIFY_TOKEN) read its base64 JSON claims. */
export const clerkToken = (sub, claims = {}) => btoa(JSON.stringify({ sub, sid: `sess_${sub}`, fva: [1, -1], ...claims }));

/** What call() sends for a person signed in with it. */
export const signedInAs = (sub, claims) => ({ auth: `Bearer ${clerkToken(sub, claims)}` });
