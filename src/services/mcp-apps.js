/**
 * MCP Apps UI resources (STATUS B17 VX8, B13 AN4 §7.3, B14 OA3 §7.2): read-only interactive cards
 * served over MCP `resources/list` and `resources/read` (`text/html;profile=mcp-app`) on both
 * `/mcp` and `/mcp/all`.
 *
 * Security invariants (VX13):
 * - Dedicated sandbox domain (`ui.devicebasedauth.org`) and strict zero-network CSP (`connectDomains: []`).
 * - Read-only presentation: approvals, gates and deposits happen ONLY on devicebasedauth.org, never
 *   inside a conversation widget that a prompt-injected model or host could script.
 * - Dynamic values are rendered exclusively via `textContent` (never `innerHTML`).
 */

export const MCP_APP_MIME = 'text/html;profile=mcp-app';
export const MCP_APP_DOMAIN = 'ui.devicebasedauth.org';
export const MCP_APP_CSP = Object.freeze({ connectDomains: [], resourceDomains: [], frameDomains: [] });

export const BALANCE_CARD_URI = 'ui://devicebasedauth.org/balance-card';
export const QUOTE_CARD_URI = 'ui://devicebasedauth.org/quote-card';
export const APPROVAL_STATUS_URI = 'ui://devicebasedauth.org/approval-status';
export const CRONLY_TIMELINE_URI = 'ui://devicebasedauth.org/cronly-timeline';
export const HASHBIN_PREVIEW_URI = 'ui://devicebasedauth.org/hashbin-preview';

export const GATEWAY_APP_URIS = Object.freeze([
  BALANCE_CARD_URI,
  QUOTE_CARD_URI,
  CRONLY_TIMELINE_URI,
  HASHBIN_PREVIEW_URI
]);
export const DBA_APP_URIS = Object.freeze([BALANCE_CARD_URI, QUOTE_CARD_URI, APPROVAL_STATUS_URI]);

const BASE_CSS = [
  ':root{color-scheme:light dark;font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.45}',
  'body{margin:0;padding:12px;background:Canvas;color:CanvasText}',
  '.card{border:1px solid color-mix(in srgb,CanvasText 16%,transparent);border-radius:10px;padding:14px}',
  'h1{font-size:15px;margin:0 0 8px;font-weight:600}',
  '.muted{opacity:.72;font-size:12px}',
  'table{width:100%;border-collapse:collapse;margin-top:8px}',
  'th,td{text-align:left;padding:6px 4px;border-bottom:1px solid color-mix(in srgb,CanvasText 12%,transparent);font-size:13px}',
  '.num{text-align:right;font-variant-numeric:tabular-nums}',
  '.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid currentColor}',
  '.ok{color:#157347}.warn{color:#b45309}.bad{color:#b91c1c}',
  '.foot{margin-top:10px;font-size:12px;opacity:.8}',
  'a{color:LinkText}'
].join('');

/** Shared bridge receiving MCP Apps `ui/notifications/tool-result` or ChatGPT `window.openai.toolOutput`. */
const BRIDGE_JS = [
  'const $=id=>document.getElementById(id);',
  'const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=String(txt);return n;};',
  'const fmtUsd=u=>typeof u==="number"?("$"+(u/1e6).toFixed(u%10000===0?2:6)+" ("+u+" µ$)"):"—";',
  'function parseResult(p){if(!p)return null;if(p.structuredContent!==undefined)return p.structuredContent;',
  'if(Array.isArray(p.content)){const t=p.content.filter(c=>c&&c.type==="text").map(c=>c.text).join("");try{return JSON.parse(t);}catch{return {text:t};}}return p;}',
  'function initBridge(render){',
  '  window.addEventListener("message",ev=>{const m=ev.data;if(!m||m.jsonrpc!=="2.0")return;',
  '    if(m.method==="ui/notifications/tool-result")render(parseResult(m.params));});',
  '  try{window.parent.postMessage({jsonrpc:"2.0",id:1,method:"ui/initialize",params:{appInfo:{name:"devicebasedauth-ui",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"}},"*");}catch{}',
  '  if(window.openai&&window.openai.toolOutput!==undefined)render(parseResult(window.openai.toolOutput));',
  '}'
].join('\n');

function widgetHtml(title, bodyScript) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${BASE_CSS}</style></head><body><main class="card"><h1 id="title">${title}</h1><div id="root" class="muted">Waiting for tool result…</div><p class="foot">Read-only view. Deposits, approvals and gates happen only on <a href="https://devicebasedauth.org/app.html" target="_blank" rel="noopener noreferrer">devicebasedauth.org</a>.</p></main><script>${BRIDGE_JS}\n${bodyScript}</script></body></html>`;
}

const BALANCE_SCRIPT = `initBridge(data=>{
  const root=$("root"); root.textContent=""; root.className="";
  if(!data){root.textContent="No balance data.";return;}
  if(Array.isArray(data.sites)){
    const tbl=el("table"); const hd=el("tr");
    for(const h of ["Site","Balance","Status"])hd.appendChild(el("th",h==="Balance"?"num":"",h));
    tbl.appendChild(hd);
    for(const s of data.sites){
      const tr=el("tr"); tr.appendChild(el("td","",s.site||""));
      const bal=s.balance&&typeof s.balance.balance_microdollars==="number"?s.balance.balance_microdollars:null;
      tr.appendChild(el("td","num",bal!==null?fmtUsd(bal):"—"));
      tr.appendChild(el("td",s.error?"bad":"ok",s.error||"ok"));
      tbl.appendChild(tr);
    }
    for(const n of (data.not_asked||[])){
      const tr=el("tr"); tr.appendChild(el("td","",n.site||"")); tr.appendChild(el("td","num","—")); tr.appendChild(el("td","muted",n.reason||"not asked")); tbl.appendChild(tr);
    }
    root.appendChild(tbl); return;
  }
  const tbl=el("table");
  const rows=[["Balance",fmtUsd(data.balance_microdollars)]];
  if(data.month&&typeof data.month.total_microdollars==="number")rows.push(["This month",fmtUsd(data.month.total_microdollars)]);
  if(data.today&&typeof data.today.total_microdollars==="number")rows.push(["Today",fmtUsd(data.today.total_microdollars)]);
  for(const [k,v] of rows){const tr=el("tr");tr.appendChild(el("td","",k));tr.appendChild(el("td","num",v));tbl.appendChild(tr);}
  root.appendChild(tbl);
});`;

const QUOTE_SCRIPT = `initBridge(data=>{
  const root=$("root"); root.textContent=""; root.className="";
  if(!data){root.textContent="No quote data.";return;}
  if(Array.isArray(data.steps)){
    const summary=el("p","","Total: "+fmtUsd(data.total_microdollars)+" (DBA fees: "+fmtUsd(data.dba_microdollars)+")");
    root.appendChild(summary);
    const tbl=el("table"); const hd=el("tr");
    for(const h of ["Tool","Status","Price"])hd.appendChild(el("th",h==="Price"?"num":"",h));
    tbl.appendChild(hd);
    for(const s of data.steps){
      const tr=el("tr"); tr.appendChild(el("td","",s.tool||""));
      tr.appendChild(el("td",s.status==="quoted"?"ok":s.status==="not_allowed"||s.status==="unknown_tool"?"bad":"warn",s.status+(s.reason?" — "+s.reason:"")));
      tr.appendChild(el("td","num",typeof s.price_microdollars==="number"?fmtUsd(s.price_microdollars):"—"));
      tbl.appendChild(tr);
    }
    root.appendChild(tbl);
    if(Array.isArray(data.sites)&&data.sites.length){
      const st=el("table"); const sh=el("tr");
      for(const h of ["Site","Needed","Balance","Enough?"])sh.appendChild(el("th",h==="Needed"||h==="Balance"?"num":"",h));
      st.appendChild(sh);
      for(const s of data.sites){
        const tr=el("tr"); tr.appendChild(el("td","",s.site||"")); tr.appendChild(el("td","num",fmtUsd(s.price_microdollars))); tr.appendChild(el("td","num",fmtUsd(s.balance_microdollars))); tr.appendChild(el("td",s.sufficient?"ok":"bad",s.sufficient?"yes":"no")); st.appendChild(tr);
      }
      root.appendChild(st);
    }
    return;
  }
  root.appendChild(el("p","",(data.operation||"Operation")+": "+fmtUsd(data.price_microdollars)));
});`;

const APPROVAL_SCRIPT = `initBridge(data=>{
  const root=$("root"); root.textContent=""; root.className="";
  if(!data){root.textContent="No status data.";return;}
  if(typeof data.approval_url==="string"&&data.approval_url.startsWith("https://devicebasedauth.org/")){
    root.appendChild(el("p","","Pending enrollment — open on devicebasedauth.org to review and approve:"));
    const p=el("p"); const a=el("a","",data.approval_url); a.href=data.approval_url; a.target="_blank"; a.rel="noopener noreferrer"; p.appendChild(a); root.appendChild(p);
    if(data.expires_at)root.appendChild(el("p","muted","Expires: "+new Date(data.expires_at*1000).toISOString()));
    return;
  }
  const items=Array.isArray(data.items)?data.items:[];
  if(!items.length){root.appendChild(el("p","muted","No pending approval or gate requests."));return;}
  const tbl=el("table"); const hd=el("tr");
  for(const h of ["Request","Action","Status"])hd.appendChild(el("th","",h));
  tbl.appendChild(hd);
  for(const it of items){
    const tr=el("tr"); tr.appendChild(el("td","",it.id||it.label||"")); tr.appendChild(el("td","",it.action||it.what||"")); tr.appendChild(el("td","warn",it.status||"pending")); tbl.appendChild(tr);
  }
  root.appendChild(tbl);
});`;

const CRONLY_TIMELINE_SCRIPT = `initBridge(data=>{
  const root=$("root"); root.textContent=""; root.className="";
  if(!data){root.textContent="No schedule or run data.";return;}
  const rows=Array.isArray(data.runs)?data.runs:Array.isArray(data.upcoming)?data.upcoming:Array.isArray(data.jobs)?data.jobs:data.id?[data]:[];
  if(!rows.length){root.textContent="No Cronly runs or jobs returned.";return;}
  const tbl=el("table"); const hd=el("tr");
  for(const h of ["Job / Run","When","Status"])hd.appendChild(el("th","",h));
  tbl.appendChild(hd);
  for(const r of rows.slice(0,50)){
    const tr=el("tr");
    tr.appendChild(el("td","",r.name||r.job_name||r.job_id||r.id||""));
    tr.appendChild(el("td","",r.next_run||r.started_at||r.scheduled_at||r.schedule||"—"));
    const st=String(r.status||r.last_status||(r.enabled===false?"paused":"scheduled"));
    const cls=/ok|success|complete|enabled|scheduled/i.test(st)?"ok":/fail|error|timeout/i.test(st)?"bad":"warn";
    tr.appendChild(el("td",cls,st));
    tbl.appendChild(tr);
  }
  root.appendChild(tbl);
});`;

const HASHBIN_PREVIEW_SCRIPT = `initBridge(data=>{
  const root=$("root"); root.textContent=""; root.className="";
  if(!data){root.textContent="No HashBin content data.";return;}
  const list=Array.isArray(data.uploads)?data.uploads:Array.isArray(data.aliases)?data.aliases:null;
  if(list){
    if(!list.length){root.textContent="No items found.";return;}
    const tbl=el("table"); const hd=el("tr");
    for(const h of ["Alias / CID","Type","Link"])hd.appendChild(el("th","",h));
    tbl.appendChild(hd);
    for(const it of list.slice(0,50)){
      const tr=el("tr");
      const key=String(it.alias||it.cid||it.hash||"");
      tr.appendChild(el("td","",key));
      tr.appendChild(el("td","",it.content_type||it.contentType||"—"));
      const td=el("td");
      if(/^[A-Za-z0-9._-]{1,128}$/.test(key)){
        const a=el("a","","Open"); a.href="https://hashbin.org/"+encodeURIComponent(key); a.target="_blank"; a.rel="noopener noreferrer"; td.appendChild(a);
      } else { td.textContent="—"; }
      tr.appendChild(td); tbl.appendChild(tr);
    }
    root.appendChild(tbl); return;
  }
  const tbl=el("table");
  const meta=[["Alias",data.alias],["CID",data.cid||data.hash],["Content-Type",data.content_type||data.contentType],["Size",typeof data.size==="number"?data.size+" bytes":null]];
  for(const [k,v] of meta){if(v){const tr=el("tr");tr.appendChild(el("td","",k));tr.appendChild(el("td","",v));tbl.appendChild(tr);}}
  if(tbl.childNodes.length)root.appendChild(tbl);
  const body=typeof data.content==="string"?data.content:typeof data.text==="string"?data.text:"";
  if(body){const pre=el("pre","",body.slice(0,4000)); pre.style.whiteSpace="pre-wrap"; pre.style.wordBreak="break-word"; pre.style.fontSize="12px"; root.appendChild(pre);}
  const ref=data.alias||data.cid||data.hash;
  if(typeof ref==="string"&&/^[A-Za-z0-9._-]{1,128}$/.test(ref)){
    const p=el("p"); const a=el("a","","Open on hashbin.org"); a.href="https://hashbin.org/"+encodeURIComponent(ref); a.target="_blank"; a.rel="noopener noreferrer"; p.appendChild(a); root.appendChild(p);
  }
});`;

const RESOURCES = Object.freeze([
  Object.freeze({
    uri: BALANCE_CARD_URI,
    name: 'balance-card',
    title: 'Balance and spend card',
    description: 'Read-only balance and spend view across devicebasedauth.org and connected sibling sites.',
    mimeType: MCP_APP_MIME,
    html: widgetHtml('Balance & spend', BALANCE_SCRIPT)
  }),
  Object.freeze({
    uri: QUOTE_CARD_URI,
    name: 'quote-card',
    title: 'Pre-spend quote card',
    description: 'Read-only price breakdown and per-site balance check before spending.',
    mimeType: MCP_APP_MIME,
    html: widgetHtml('Price quote', QUOTE_SCRIPT)
  }),
  Object.freeze({
    uri: APPROVAL_STATUS_URI,
    name: 'approval-status',
    title: 'Pending approval & gate status',
    description: 'Read-only status of pending enrollments and gate requests. Approvals happen only on devicebasedauth.org.',
    mimeType: MCP_APP_MIME,
    html: widgetHtml('Approval status', APPROVAL_SCRIPT)
  }),
  Object.freeze({
    uri: CRONLY_TIMELINE_URI,
    name: 'cronly-timeline',
    title: 'Cronly schedule & run timeline',
    description: 'Read-only timeline of Cronly jobs, upcoming schedules and recent runs.',
    mimeType: MCP_APP_MIME,
    html: widgetHtml('Cronly timeline', CRONLY_TIMELINE_SCRIPT)
  }),
  Object.freeze({
    uri: HASHBIN_PREVIEW_URI,
    name: 'hashbin-preview',
    title: 'HashBin page & upload preview',
    description: 'Read-only preview card for HashBin pages, uploads and aliases (reverse-mode MCP App).',
    mimeType: MCP_APP_MIME,
    html: widgetHtml('HashBin preview', HASHBIN_PREVIEW_SCRIPT)
  })
]);

const UI_META = Object.freeze({ ui: Object.freeze({ domain: MCP_APP_DOMAIN, csp: MCP_APP_CSP }) });

/** MCP `resources/list` entries for the allowed UI resource URIs. */
export function listMcpAppResources(allowedUris = DBA_APP_URIS) {
  const allow = new Set(allowedUris);
  return RESOURCES.filter(r => allow.has(r.uri)).map(({ uri, name, title, description, mimeType }) => ({
    uri, name, title, description, mimeType, _meta: UI_META
  }));
}

/** MCP `resources/read` result for one UI resource, or null if unknown / not allowed. */
export function readMcpAppResource(uri, allowedUris = DBA_APP_URIS) {
  if (typeof uri !== 'string' || !allowedUris.includes(uri)) return null;
  const found = RESOURCES.find(r => r.uri === uri);
  if (!found) return null;
  return { contents: [{ uri: found.uri, mimeType: found.mimeType, text: found.html, _meta: UI_META }] };
}

/** Build tool `_meta` for MCP Apps (`_meta.ui.resourceUri`, `openai/outputTemplate`) and invocation status strings. */
export function toolUiMeta(tool) {
  const meta = {};
  if (tool.ui_resource) {
    meta.ui = { resourceUri: tool.ui_resource };
    meta['openai/outputTemplate'] = tool.ui_resource;
  }
  if (tool.invoking) meta['openai/toolInvocation/invoking'] = tool.invoking;
  if (tool.invoked) meta['openai/toolInvocation/invoked'] = tool.invoked;
  return Object.keys(meta).length ? meta : undefined;
}
