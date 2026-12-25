import { object, read, string, write } from './tool-schema.js';

/** MCP tools for the account named to act for a site (^site-delegate). Naming one and accepting need the owner's approval: request_change. */
export const DELEGATE_TOOLS = [
  { name: 'list_audience_delegates', title: 'List accounts that may act for a site', annotations: read, thirdParty: [], description: 'Accounts named to act for a site: for the sites this account owns, and the sites it was asked to act for. state is asked, waiting (accepted; it may act from since), active, declined, withdrawn or stopped. To name one, use request_change with kind audience_delegate and params { audience, account }; to accept, kind audience_delegate_accept and params { audience }.', inputSchema: object(), path: '/api/v1/audience-delegates' },
  { name: 'end_audience_delegate', title: 'Stop an account acting for a site', annotations: write(true, false), thirdParty: [], namedAudiences: true, description: 'End it at once, as the site\'s owner or as the account named: decline, withdraw or stop. A server that uses the named account\'s key for the site is refused from its next request. Ask the user first.', inputSchema: object({ name: string }, ['name']), path: '/api/v1/audience-delegates/:name', method: 'DELETE' }
];
