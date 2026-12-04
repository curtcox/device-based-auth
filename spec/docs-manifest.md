# Docs manifest, version 1 (`dba-docs/1`)

Status: built (STATUS B18 DX1, decision D38). The contract between the docs of
devicebasedauth.org, hashbin.org, cronly and subetha ([plan](../todo/interactive_docs.md) §3).
Each site publishes `/docs/manifest.json`, generated at docs build time by the shared docs kit
(`packages/docs-kit/`); it is never edited by hand. Links between the four sites' docs, federated
search and the "examples using this" lists all resolve through these manifests.

JSON Schema: [docs-manifest.schema.json](docs-manifest.schema.json). Vectors:
[vectors/docs-manifest.json](vectors/docs-manifest.json) (manifests that must validate and ones
that must not, with the problem each has).

## 1. Document

```json
{
  "format": "dba-docs/1",
  "site": "dba",
  "origin": "https://devicebasedauth.org",
  "generated_by": "docs-kit 1.0.0",
  "entries": [ { "id": "dba:concept/grant", "kind": "concept", "site": "dba", "title": "Grant", "summary": "…", "url": "/docs/concepts/grant.html", "status": "stable", "links": { "see_also": ["dba:concept/action"] } } ]
}
```

| Member | Meaning |
|--------|---------|
| `format` | `dba-docs/1`. |
| `site` | The publishing site: `dba`, `hashbin`, `cronly` or `subetha`. |
| `origin` | Scheme and host the entries' path URLs are relative to. |
| `generated_by` | The kit version that built it (informational). |
| `entries` | Every entry the site publishes, sorted by id. |
| `shards` | Instead of `entries` when the manifest would pass 60 KiB: paths of `/docs/manifest-<name>.json` files, each a manifest with the same head and part of the entries. Sites shard by kind, then by size. |

Readers MUST ignore unknown top-level members.

## 2. Entry IDs

| Kind | ID form | Published by |
|------|---------|--------------|
| `concept` | `<site>:concept/<slug>` | its site |
| `operation` | `<site>:op/<operationId>` (the OpenAPI `operationId`) | its site |
| `error` | `<site>:error/<code>` | its site |
| `price` | `<site>:price/<operation>` | its site |
| `tool` | `<site>:tool/<name>` (an MCP tool) | its site |
| `cli` | `<site>:cli/<command>` | its site |
| `guide` | `<site>:guide/<slug>` | its site |
| `example` | `<site>:example/<slug>`, or `x:example/<slug>` for interop and vendor recipes | its site; `x:` on dba |
| `vendor` | `vendor:<name>` | dba |

`<site>` is one of the four site keys. A slug is 1–128 characters of `[A-Za-z0-9_.-]` starting
with a letter or digit; a vendor name is 1–64 of `[a-z0-9-]`. IDs are stable: renaming one is a
breaking change for every page that links to it.

## 3. Entries

Every entry has:

| Member | Meaning |
|--------|---------|
| `id`, `kind`, `site` | The ID and the kind and site it names (`x` for `x:` examples, `vendor` for vendors). |
| `title` | Short name. |
| `summary` | One sentence (at most 300 characters), used in search results and link previews. |
| `url` | A path on `origin` (with an anchor where the entry is part of a page) or an `https:` URL. |
| `status` | `stable`, `beta`, or `not_live` (built, but its live check on production has not passed). |
| `links` | Typed links: `uses`, `explains`, `see_also`, `requires` (lists of IDs, written in the sources), and `used_by` (generated: every entry of the same manifest that `uses` or `explains` this one). |
| `facets` | Optional search facets: `vendors` (names), `languages`, `runnable` (boolean). |

Kind-specific members: an `operation` has `method`, `path` (the OpenAPI template), `access` and
`billable` (the price entry ID, or null); an `error` has `http_status`; a `price` has
`microdollars`. Readers MUST ignore members they do not know.

## 4. Sources

The kit reads each site's sources and never migrates them (plan §3.3):

### 4.1 HTML pages

A hand-written page declares itself with one block in its `<head>`:

```html
<script type="application/json" id="dba-docs">{"id":"dba:guide/joined","kind":"guide","summary":"…","links":{"explains":["dba:concept/joined-account"]}}</script>
```

and may mark references with `data-concept`, `data-op`, `data-example` or `data-ref` attributes
holding IDs. Every such ID must resolve. The page's h2 and h3 headings become search sections;
a heading without an `id` gets the slug of its text (lower case, runs of other characters as `-`,
numbered on repeats), which the kit's page script also assigns at run time.

### 4.2 Markdown pages and concept files

Concept files are `docs/concepts/<slug>.md`, one concept each, with front matter:

```markdown
---
title: Grant
summary: A grant is one rule in a credential.
status: stable
spec: spec/evaluation.md
vendors: [github]
links:
  uses: [dba:op/post_api_v1_inspect]
  see_also: [dba:concept/action, dba:concept/constraint]
---
Body in Markdown. Links whose target is an ID, like [actions](dba:concept/action), resolve
through the manifests. <!-- example: dba:example/whoami --> embeds an example.
```

Front matter is a strict subset of YAML: `key: value` scalars (strings, quoted or plain;
numbers; `true`, `false`, `null`), inline lists `[a, b]`, and one level of nesting by two-space
indentation (maps or `- item` lists). Anything else is an error, so no YAML library is needed.

## 5. Link checking

A docs build fails when any `links` ID, page reference or Markdown ID link does not resolve
through the site's own entries or the copies of the other sites' manifests in
`docs/sibling-manifests/` (refreshed by `scripts/sync-docs-manifests.mjs`; plan Q6).

## 6. Search index

Alongside the manifest each site publishes `/docs/search-index.json`
(`format: "dba-docs-search/1"`): `site`, `origin`, `siblings` (the other docs origins to load),
`synonyms`, and `records` (or `shards`, as for the manifest). A record is an entry or a page
section: `id`, `site`, `kind` (`section` for page sections), `title`, `summary`, `url`, and
optionally `headings`, `body` (trimmed text), `exact` (ids, error codes, operation paths and CLI
commands matched exactly) and `facets`. Both files are served with
`Access-Control-Allow-Origin: *`.
