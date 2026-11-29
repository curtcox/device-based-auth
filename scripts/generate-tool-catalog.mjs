// Writes spec/tools/devicebasedauth.org.json, DBA's own MCP tool catalog (STATUS B17 VX8), from
// MCP_TOOLS and API_ROUTES. src/services/tool-catalog.test.js fails on drift.
import { writeFileSync } from 'node:fs';
import { API_ROUTES } from '../src/index.js';
import { toolCatalog } from '../src/api/mcp.js';
writeFileSync('spec/tools/devicebasedauth.org.json', JSON.stringify(toolCatalog(API_ROUTES), null, 2) + '\n');
console.log('wrote spec/tools/devicebasedauth.org.json');
