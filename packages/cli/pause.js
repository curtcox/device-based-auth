/** Every wait before asking the server again, in one place so that tests can shorten them all (test-utils/quick-pause.js). */
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
