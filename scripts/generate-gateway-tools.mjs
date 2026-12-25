// Writes src/services/gateway-tools.js, the gateway's (/mcp/all, task B17 VX8) tool list, from
// the sibling sites' catalogs in spec/tools/: each tool offered (WRITE_TOOLS in
// gateway-tools.mjs) flat as <namespace>_<name> with the same schema and annotations. src/services/gateway.test.js fails on drift; `npm run docs:generate`
// rewrites it.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildGatewayTools } from './gateway-tools.mjs';

const read = site => JSON.parse(readFileSync(`spec/tools/${site}.json`, 'utf8'));
writeFileSync('src/services/gateway-tools.js', buildGatewayTools(read));
console.log('wrote src/services/gateway-tools.js');
