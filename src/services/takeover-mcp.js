import { object, read, string, write } from './tool-schema.js';

/** MCP tools for taking a site over by domain proof (^audience-reclaim). */
const path = '/api/v1/audience-takeovers/:name';

export const TAKEOVER_TOOLS = [
  { name: 'list_audience_takeovers', title: 'List site takeovers', annotations: read, thirdParty: [], description: 'Requests to take over a site: those this account made, and those other accounts made for its sites. state is waiting, ready (the wait is over), refused, withdrawn or expired.', inputSchema: object(), path: '/api/v1/audience-takeovers' },
  { name: 'take_over_audience', title: 'Take over a site', annotations: { ...write(true, false), openWorldHint: true }, thirdParty: ['audience'], namedAudiences: true, invoking: 'Checking the domain…', invoked: 'Domain checked', description: 'Take over a site the user runs that another devicebasedauth.org account registered. First publish the document from audience_domain_proof, then call this: outcome waiting means its owner was told and may refuse for 7 days. After takeover.due_at publish a new proof and call again before takeover.expires_at: outcome moved, and every credential the old owner issued for the site is revoked. outcome unproven gives the reason. Charges the read price per check, the audience price to ask (with three notices) and again to move.', inputSchema: object({ name: string }, ['name']), path, method: 'POST' },
  { name: 'end_audience_takeover', title: 'Refuse or withdraw a site takeover', annotations: write(true, false), thirdParty: [], namedAudiences: true, description: 'End a request to take over a site: refuse it as the account that owns the site, or withdraw it as the account that asked. Ask the user first. To hand the site over instead, use request_change with kind audience_handover and params { audience }.', inputSchema: object({ name: string }, ['name']), path, method: 'DELETE' }
];
