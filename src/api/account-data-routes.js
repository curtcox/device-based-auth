import { PUBLIC, SESSION } from '../auth/scopes.js';

const V1 = '/api/v1';

/**
 * What PRINCIPLES.md asks every service to publish about itself and give back to its users: the
 * generated price list (§4.1.6, §4.2.4), its aggregate books (§4.3.4) and the account-wide export (§3.1.1). Declared here and
 * spread into API_ROUTES (src/index.js), which stays the only dispatch table.
 */
export const ACCOUNT_DATA_ROUTES = [
  { method: 'GET', path: `${V1}/prices`, access: PUBLIC, handler: 'prices', summary: 'The price list generated from the cost model, labeled with operator and platform: per operation its price, worst-case cost, floor, 50% ceiling, margin and status (PRINCIPLES.md §4.1.6, §4.2.4; pricing/prices.json).' },
  { method: 'GET', path: `${V1}/books`, access: PUBLIC, handler: 'books', summary: 'Aggregate books for the last twelve months (format dba-books/1): revenue, the share kept, measured infrastructure cost, fixed costs, surplus and margin per month, and the reserve target. Totals only; no account appears (PRINCIPLES.md §4.3.3, §4.3.4).' },
  { method: 'GET', path: `${V1}/export`, access: SESSION, handler: 'export', billable: 'export', summary: 'Account-wide export (format dba-account-export/1, spec/account-export.md): every section the account keeps, paged; follow next_cursor until null. Each page is charged the export price.' },
];
