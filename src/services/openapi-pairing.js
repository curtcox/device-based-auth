/** Request bodies and summaries of the pairing routes (spec/pairing.md), by route handler name. */
const code = { type: 'string', maxLength: 40, description: 'The 8-character code, like K7QM-2X9D. Case, spaces and dashes do not matter.' };
const request = { type: 'string', description: 'A dba-enroll+jwt signed by the new device\'s key (as for POST /api/v1/enrollments). Its aud and grants are ignored: pairing always makes a dashboard device.' };
const comparison = { type: 'string', maxLength: 64, description: 'The cmp_… id that comparing returned to this device.' };
const byCode = { type: 'object', required: ['code'], properties: { code } };

export const PAIRING_BODIES = {
  'pair-start': { type: 'object', required: ['request'], properties: { request } },
  'pair-join': { type: 'object', required: ['code', 'request'], properties: { code, request, comparison: { ...comparison, description: `${comparison.description} Needed to join with a code that was compared.` } } },
  'pair-wait': { type: 'object', required: ['ticket'], properties: { ticket: { type: 'string', description: 'The prw_… ticket the new device was given.' } } },
  'pair-claim': { type: 'object', properties: { code, nearby_number: { type: 'integer', description: 'Instead of code, on the same network: the 4 digits the new device shows.' } } },
  'pair-compare': byCode, 'pair-invite': { type: 'object', required: ['code', 'comparison'], properties: { code, comparison } },
  'pair-status': byCode, 'pair-ask': byCode, 'pair-deny': byCode,
  'pair-approve': { type: 'object', required: ['code'], properties: { code, device_name: { type: 'string', maxLength: 100, description: 'A better name for the new device.' } } },
};

export const PAIRING_SUMMARIES = {
  'pair-start': 'Add this device to an account by letting a signed-in device read its screen: returns a code that works once within 2 minutes, a link to show as a QR code, a number (nearby_number) for a signed-in device on the same network, and a ticket to poll with. Free, no sign-in (spec/pairing.md).',
  'pair-join': 'The other way round: a new device sends the code a signed-in device shows. Returns a ticket to poll with and the two-digit number both screens show.',
  'pair-wait': 'The new device asks whether it is in: open, read, approved (with its credential), denied or expired. confirm_url: the signed-in device asked for a passkey that may be on this one; answer it there or at /gate-links.',
  'pair-offer': 'A signed-in device shows a code for a new device to read. At most 60 codes an hour per account.',
  'pair-claim': 'A signed-in device sends the code a new device shows, or on the same network its nearby_number, and learns which device it is. Approving is a separate step.',
  'pair-compare': 'A signed-in device sends the code another signed-in device shows, to find out whether both are in one account: { same_account, account_ending, by, comparison }. Adds nothing. To join the other account, send comparison with the code to /join; to bring the other device to this account, send both to /invite.',
  'pair-invite': 'After comparing: ask the other device to join this account instead. Returns a code like /offer, good for 10 minutes, which the other device finds as invite in its /status; approving it is the usual separate step.',
  'pair-status': 'Follow a pairing of this account: the new device, whether it asked from the same network, the number both screens show, and what approving still needs. While its own code waits: the new devices waiting on its network (nearby). After another signed-in device compared: that one\'s name (by), the end of its account id, whether the accounts are one, and the code it invites this device with (invite).',
  'pair-ask': 'Ask the account\'s gates to confirm this device, like /session/reverify, and let the new device answer with a passkey it holds: its /wait then carries confirm_url. Poll /session/reverify for the result.',
  'pair-approve': 'Put the new device on this account as a dashboard device. Free, at most 10 an hour. Needs a confirmation from the last 10 minutes when the account has a passkey or another gate that can give one.',
  'pair-deny': 'Refuse the new device, or withdraw a code nobody has read.',
};
