/**
 * The model broker core (task B17 VX10, todo/vendor_integrations.md §4 VX10,
 * todo/anthropic_integration.md §11.2): sites and devices call a model family through DBA, which
 * checks the grant, picks the payer, charges its fee and forwards the request; no prompt or output
 * is logged or stored.
 *
 * Wave 1 serves the `link` payer only: the account's own provider link (VX2) whose adapter can
 * serve the family (Claude: an Anthropic link, a Google link to Vertex AI or an Azure link to
 * Foundry; OpenAI: an OpenAI link or an Azure link to Azure OpenAI), so the vendor bills the user's own organization and DBA charges only
 * `broker_fee`. The operator-paid `balance` payer is services/broker-operator.js (off until the
 * operator registrations D26, D29, D35); Linked billing (AN7) is not built. Families and routes are data here, so OpenAI and Gemini, and Claude through Foundry or
 * Vertex, are additions to FAMILIES rather than new handlers.
 */
import { assert } from '../utils/errors.js';
import { extractRequestedTools } from './broker-tools.js';
import { GRANT_LINK_ID } from '../../packages/verify/src/model-limits.js';
import { DAY } from '../utils/time.js';

/** Payers a call may name (task B17 VX10, B13 AN7). */
export const PAYERS = ['linked', 'link', 'balance'];
/** Grant action for every broker call: `dba:models:invoke`, its resource `<family>/<model>`. */
export const BROKER_SCOPE = 'models:invoke';
/** The largest `max_tokens` (or equivalent) a call may ask for. */
export const BROKER_MAX_TOKENS = 64_000;
/** Request bodies above this are refused (long documents belong in a vendor Files API). */
export const BROKER_MAX_BODY = 1024 * 1024;
const MODEL = /^[a-z0-9][a-z0-9.:@_-]{0,99}$/;
/** A vendor's background response id (OpenAI and Azure OpenAI: resp_…). */
export const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,200}$/;
/** How long DBA remembers which link made a background response (OpenAI keeps them 30 days). */
export const BROKER_RESPONSE_TTL_MS = 30 * DAY;

/**
 * Model families: per link provider, the link operation that pays, the vendor URL and headers,
 * and the body members a call may not carry (tools and server-side execution are off until a
 * grant can name them, VX10 hygiene).
 */
export const FAMILIES = Object.freeze({
  claude: {
    vendor: 'anthropic',
    forbidden: ['mcp_servers', 'container', 'metadata'],
    maxTokens: body => body.max_tokens,
    routes: {
      anthropic: {
        operation: 'messages',
        serves: () => true,
        url: () => 'https://api.anthropic.com/v1/messages',
        body: body => body,
        headers: (token, request) => ({ Authorization: `Bearer ${token}`, 'anthropic-version': versionHeader(request) })
      },
      // Claude on Vertex AI in the user's own Google project (B16 §17): the model goes in the URL,
      // the API version in the body; the link must name the project id and a region.
      google: {
        operation: 'vertex',
        serves: link => Boolean(link.target?.project_id && link.target?.region),
        url: (link, body) => {
          const { project_id: project, region } = link.target;
          const host = region === 'global' ? 'aiplatform.googleapis.com' : `${region}-aiplatform.googleapis.com`;
          return `https://${host}/v1/projects/${project}/locations/${region}/publishers/anthropic/models/${encodeURIComponent(body.model)}:${body.stream ? 'streamRawPredict' : 'rawPredict'}`;
        },
        body: ({ model: _model, ...rest }) => ({ anthropic_version: 'vertex-2023-10-16', ...rest }),
        headers: token => ({ Authorization: `Bearer ${token}` })
      },
      // Claude in Microsoft Foundry (B15 §16): the Anthropic API on the user's Foundry resource,
      // billed to their Azure subscription; `model` is their deployment name.
      microsoft: {
        operation: 'foundry',
        serves: link => Boolean(link.target?.foundry_resource),
        url: link => `https://${link.target.foundry_resource}.services.ai.azure.com/anthropic/v1/messages`,
        body: body => body,
        headers: (token, request) => ({ Authorization: `Bearer ${token}`, 'anthropic-version': versionHeader(request) })
      }
    }
  },
  // OpenAI's Responses API (B14 §11): nothing is stored at OpenAI (store is forced false, so
  // conversations and previous responses are refused) except a `background: true` response, which
  // the vendor must keep for retrieval (in the link's own organization, never operator-paid), and
  // each DBA account has its own stable safety_identifier, so a block hits one account rather than
  // the link's whole project.
  openai: {
    vendor: 'openai',
    forbidden: ['conversation', 'previous_response_id', 'prompt', 'safety_identifier', 'user'],
    maxTokens: body => body.max_output_tokens,
    tokenField: 'max_output_tokens',
    prepare: (body, { safetyIdentifier }) => ({ ...body, store: body.background === true, safety_identifier: safetyIdentifier }),
    routes: {
      openai: {
        operation: 'responses',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/responses',
        followUp: (_link, id) => `https://api.openai.com/v1/responses/${id}`,
        body: body => body,
        headers: token => ({ Authorization: `Bearer ${token}` })
      },
      // Azure OpenAI in the user's Foundry resource (v1 API); `model` is their deployment name.
      microsoft: {
        operation: 'foundry',
        serves: link => Boolean(link.target?.foundry_resource),
        url: link => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/responses`,
        followUp: (link, id) => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/responses/${id}`,
        body: body => body,
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  },
  // OpenAI Realtime ephemeral client secrets (VX10/OA11): TTL ≤ 120 s, through an OpenAI link's
  // `realtime` operation, with per-account OpenAI-Safety-Identifier. Grant resources: openai-realtime/<model>.
  'openai-realtime': {
    vendor: 'openai', noun: 'OpenAI Realtime client secrets',
    routes: {
      openai: {
        operation: 'realtime',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/realtime/client_secrets',
        headers: (token, _request, safetyIdentifier) => ({ Authorization: `Bearer ${token}`, 'OpenAI-Safety-Identifier': safetyIdentifier })
      }
    }
  },
  // OpenAI Audio Transcriptions (VX10 / OA8 §11.4): voice-note transcription through an OpenAI link (`audio`) or Azure Foundry link.
  'openai-audio': {
    vendor: 'openai', noun: 'OpenAI audio transcriptions',
    routes: {
      openai: {
        operation: 'audio',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/audio/transcriptions',
        headers: (token, _request, safetyIdentifier) => ({ Authorization: `Bearer ${token}`, 'OpenAI-Safety-Identifier': safetyIdentifier })
      },
      microsoft: {
        operation: 'foundry',
        serves: link => Boolean(link.target?.foundry_resource),
        url: link => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/audio/transcriptions`,
        headers: (token, _request, safetyIdentifier) => ({ Authorization: `Bearer ${token}`, 'OpenAI-Safety-Identifier': safetyIdentifier })
      }
    }
  },
  // OpenAI webhook endpoint management through an OpenAI link (VX4(b) / OA9 §12.1).
  'openai-webhooks': {
    vendor: 'openai', noun: 'OpenAI webhook endpoints',
    routes: {
      openai: {
        operation: 'webhooks',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/webhook_endpoints',
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  },
  // OpenAI Batch API (VX10 / OA8 §11.4): bulk async jobs through an OpenAI link (`batches`) or Azure Foundry link.
  'openai-batches': {
    vendor: 'openai', noun: 'OpenAI batches',
    routes: {
      openai: {
        operation: 'batches',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/batches',
        headers: token => ({ Authorization: `Bearer ${token}` })
      },
      microsoft: {
        operation: 'foundry',
        serves: link => Boolean(link.target?.foundry_resource),
        url: link => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/batches`,
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  },
  // Anthropic Message Batches API (VX10 / AN8): bulk async jobs through an Anthropic link (`batches`).
  'claude-batches': {
    vendor: 'anthropic', noun: 'Claude message batches',
    routes: {
      anthropic: {
        operation: 'batches',
        serves: () => true,
        url: () => 'https://api.anthropic.com/v1/messages/batches',
        headers: (token, request) => ({ Authorization: `Bearer ${token}`, 'anthropic-version': versionHeader(request) })
      }
    }
  },
  // OpenAI Vector Stores (VX10 / OA8 §11.4): sync HashBin pages into a user's vector store through
  // their OpenAI link (`vector_stores`) or Azure Foundry link. Not ZDR-eligible (explicitly disclosed).
  'openai-vector-stores': {
    vendor: 'openai', noun: 'OpenAI vector stores',
    routes: {
      openai: {
        operation: 'vector_stores',
        serves: () => true,
        url: () => 'https://api.openai.com/v1/vector_stores',
        filesUrl: () => 'https://api.openai.com/v1/files',
        headers: token => ({ Authorization: `Bearer ${token}` })
      },
      microsoft: {
        operation: 'foundry',
        serves: link => Boolean(link.target?.foundry_resource),
        url: link => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/vector_stores`,
        filesUrl: link => `https://${link.target.foundry_resource}.openai.azure.com/openai/v1/files`,
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  },
  // Anthropic Files API (VX10 / AN11 §12.3): list, read, download and delete files generated by
  // Claude skills/code execution through an Anthropic link (`files`) for publishing to HashBin.
  'claude-files': {
    vendor: 'anthropic', noun: 'Claude Files API',
    routes: {
      anthropic: {
        operation: 'files',
        serves: () => true,
        url: () => 'https://api.anthropic.com/v1/files',
        headers: (token, request) => ({
          Authorization: `Bearer ${token}`,
          'anthropic-version': versionHeader(request),
          'anthropic-beta': 'files-api-2025-04-14'
        })
      }
    }
  },
  // Anthropic usage & cost reports (VX10 spend rows, AN §11.2): read-only organization spend
  // through an Anthropic link's `usage` operation.
  'claude-usage': {
    vendor: 'anthropic', noun: 'Anthropic usage reports',
    routes: {
      anthropic: {
        operation: 'usage',
        serves: () => true,
        url: (_link, query) => `https://api.anthropic.com/v1/organizations/${query.endpoint}?${query.params}`,
        headers: (token, request) => ({ Authorization: `Bearer ${token}`, 'anthropic-version': versionHeader(request) })
      }
    }
  },
  // Azure Cost Management spend reports (VX10 spend rows, MS11 §16.3): read-only month-to-date
  // or custom-range cost query through an Azure link's `management` operation (Cost Management Reader).
  'azure-usage': {
    vendor: 'microsoft', noun: 'Azure Cost Management reports',
    routes: {
      microsoft: {
        operation: 'management',
        serves: link => Boolean(link.target?.subscription_id),
        url: link => `https://management.azure.com/subscriptions/${link.target.subscription_id}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`,
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  },
  // Managed Agents sessions (VX10 sessions adapter, AN §13.1): agents the user made in their own
  // Anthropic organization, run through an Anthropic link's `agents` operation. Only Anthropic
  // serves them (not Vertex or Foundry). Grant resources name agents: claude-agents/<agent id>.
  'claude-agents': {
    vendor: 'anthropic', noun: 'Claude Managed Agents sessions',
    routes: {
      anthropic: {
        operation: 'agents',
        serves: () => true,
        url: () => 'https://api.anthropic.com/v1/sessions',
        followUp: (_link, id) => `https://api.anthropic.com/v1/sessions/${id}`,
        headers: (token, request) => ({ Authorization: `Bearer ${token}`, 'anthropic-version': versionHeader(request), 'anthropic-beta': 'managed-agents-2026-04-01' })
      }
    }
  },
  // Gemini on Vertex AI in the user's own Google project (B16 GO13): generateContent with the
  // model and stream choice in the URL; `model` and `stream` are the broker's own members.
  gemini: {
    vendor: 'google',
    forbidden: ['cachedContent', 'labels'],
    maxTokens: body => body.generationConfig?.maxOutputTokens,
    tokenField: 'generationConfig.maxOutputTokens',
    routes: {
      google: {
        operation: 'vertex',
        serves: link => Boolean(link.target?.project_id && link.target?.region),
        url: (link, body) => {
          const { project_id: project, region } = link.target;
          const host = region === 'global' ? 'aiplatform.googleapis.com' : `${region}-aiplatform.googleapis.com`;
          return `https://${host}/v1/projects/${project}/locations/${region}/publishers/google/models/${encodeURIComponent(body.model)}:${body.stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
        },
        body: ({ model: _model, stream: _stream, ...rest }) => rest,
        headers: token => ({ Authorization: `Bearer ${token}` })
      }
    }
  }
});

function versionHeader(request) {
  const asked = request.headers.get('anthropic-version');
  return asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : '2023-06-01';
}

/** The grant resource a call names: `claude/claude-sonnet-4-5`. */
export const brokerResource = (family, model) => `${family}/${model}`;

/**
 * Check a broker request body for a family: { model, link?, body } where body is what goes to the
 * vendor (without `link`). Refuses tools and other server-side features, and oversized outputs.
 */
export function cleanBrokerRequest(family, input) {
  const spec = FAMILIES[family];
  assert(input && typeof input === 'object' && !Array.isArray(input), 'invalid_request', 'The body must be a JSON object');
  const { link, payer, ...body } = input;
  assert(typeof body.model === 'string' && MODEL.test(body.model), 'invalid_model', 'model must name a model or deployment, e.g. claude-sonnet-4-5 or gpt-5-mini');
  const max = spec.maxTokens(body);
  const field = spec.tokenField ?? 'max_tokens';
  assert(Number.isSafeInteger(max) && max >= 1 && max <= BROKER_MAX_TOKENS, 'invalid_max_tokens', `${field} must be a whole number from 1 to ${BROKER_MAX_TOKENS}`);
  assert(body.background === undefined || (family === 'openai' && typeof body.background === 'boolean'), 'invalid_request', 'background must be true or false, and only OpenAI responses run in the background');
  assert(!(body.background && body.stream), 'invalid_request', 'A background response is not streamed here; poll GET /api/v1/openai/responses/<id>');
  assert(family !== 'openai' || body.store === undefined || body.store === (body.background === true), 'store_not_allowed', 'The broker sets store itself: false, except for background responses, which OpenAI must keep until you delete them');
  const forbidden = spec.forbidden.filter(k => body[k] !== undefined);
  assert(!forbidden.length, 'tools_not_allowed', `The broker does not forward ${forbidden.join(', ')}: remote servers, containers and stateful features are off`, 400, { members: forbidden });
  const tools = extractRequestedTools(family, body);
  assert(body.stream === undefined || typeof body.stream === 'boolean', 'invalid_request', 'stream must be true or false');
  assert(link === undefined || (typeof link === 'string' && GRANT_LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  assert(payer === undefined || PAYERS.includes(payer), 'invalid_payer', `payer must be one of ${PAYERS.join(', ')}`);
  assert(!(payer === 'balance' && link !== undefined), 'invalid_payer', 'An operator-paid call (payer balance) names no link');
  assert(!(payer === 'linked' && link !== undefined), 'invalid_payer', 'A Linked billing call (payer linked) names no link');
  assert(!(payer === 'linked' && family !== 'claude'), 'invalid_payer', 'Linked billing (payer linked) is only available for Claude Messages calls');
  return { model: body.model, link, payer, body, tools };
}

/**
 * The link that pays: the one asked for, else the account's only live link that serves the family.
 * `links` is the account's list (GET /api/v1/links items). When a device grant pins `limits.links`,
 * `allowedLinks` restricts candidate links so unpermitted links are never chosen or leaked.
 */
export function chooseLink(family, links, asked, allowedLinks = null) {
  const routes = FAMILIES[family].routes;
  const noun = FAMILIES[family].noun ?? `${family} models`;
  const serving = links.filter(l => Object.hasOwn(routes, l.provider) && l.operations.includes(routes[l.provider].operation) && routes[l.provider].serves(l));
  if (asked) {
    assert(!allowedLinks || allowedLinks.includes(asked), 'link_not_granted', 'This credential may not use that provider link; its matching grant restricts limits.links', 403);
    const link = links.find(l => l.id === asked);
    assert(link, 'link_not_found', 'No link with that id on this account', 404);
    assert(serving.includes(link), 'link_cannot_serve', `That link cannot serve ${noun} (it is a ${link.provider} link for ${link.operations.join(', ')}${link.provider === 'google' ? '; Claude on Vertex AI also needs the link\'s project_id and region' : ''})`, 409);
    return link;
  }
  // A capped link remains a candidate: it must return its cap refusal, without silently picking
  // another payer when a second link is present.
  const live = serving.filter(l => l.status === 'live' || l.status === 'at_limit');
  if (allowedLinks) {
    const permitted = live.filter(l => allowedLinks.includes(l.id));
    if (permitted.length === 1) return permitted[0];
    assert(permitted.length <= 1, 'link_required', `More than one permitted link can serve ${noun}; name one in "link"`, 409, { links: permitted.map(l => l.id) });
    if (allowedLinks.length === 1) {
      const pinned = links.find(l => l.id === allowedLinks[0]);
      if (pinned) {
        assert(serving.includes(pinned), 'link_cannot_serve', `The grant's pinned link cannot serve ${noun}`, 409);
        return pinned;
      }
      assert(!live.length, 'link_not_granted', 'None of this account\'s live links for this family are permitted by the credential\'s limits.links', 403);
      assert(false, 'link_not_found', 'The provider link pinned by this credential no longer exists on this account', 404);
    }
    assert(!live.length, 'link_not_granted', 'None of this account\'s live links for this family are permitted by the credential\'s limits.links', 403);
    const nonLive = serving.find(l => allowedLinks.includes(l.id));
    if (nonLive) return nonLive;
    assert(false, 'no_payer', `No live permitted link can pay for ${noun}. Verify one of the links named in limits.links`, 402, { payers_tried: ['link'] });
  }
  assert(live.length, 'no_payer', `No live link can pay for ${noun}. Link your ${FAMILIES[family].vendor} organization on the Sites page, or name payer balance for an operator-paid call where it is offered`, 402, { payers_tried: ['link'] });
  assert(live.length === 1, 'link_required', `More than one link can serve ${noun}; name one in "link"`, 409, { links: live.map(l => l.id) });
  return live[0];
}

/**
 * A vendor's non-2xx answer in the VX1 error shape: { error, code: "<vendor>_<status>", <vendor>: {…} }.
 * The vendor's own message is kept (it is about the caller's request), its status too, except
 * that 401/403 (the link's token) become 502: the caller's credential was fine.
 */
export function vendorError(vendor, status, text) {
  let detail;
  try { detail = JSON.parse(text); } catch { detail = { message: String(text).slice(0, 500) }; }
  const message = detail?.error?.message ?? detail?.message ?? `${vendor} answered HTTP ${status}`;
  return { status: status === 401 || status === 403 ? 502 : status, body: { error: String(message).slice(0, 500), code: `${vendor}_${status}`, [vendor]: detail } };
}

/**
 * The stable, opaque end-user id a vendor sees for one DBA account (OpenAI's safety_identifier):
 * an HMAC of the account under a per-provider label, so vendors cannot link accounts across
 * providers and nobody can reverse it to the account id.
 */
export async function vendorUserId(secret, provider, account) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tag = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`vendor-user:${provider}:${account}`)));
  return `dba_${[...tag.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}
