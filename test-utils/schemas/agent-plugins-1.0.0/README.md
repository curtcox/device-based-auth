# Agent Plugins 1.0.0 schemas

Unmodified schemas downloaded on 2026-12-02 from the specification's canonical URLs:

- [plugin.schema.json](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json)
  SHA-256 `0a4aad95ce337878ad38802ebf0daa3fde76abe3f65400c86bcbb1ec0b3ab883`.
- [mcp.schema.json](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json)
  SHA-256 `6539175bfcdf43085855183e86da40ea94b166547a72b47ae9a0a390516d3acb`.

`scripts/plugin-schemas.test.js` validates the OpenAI build against these copies without network
access. The [specification](https://agent-plugins.org/specification) also has semantic requirements:
skills are discovered under `skills/`, and MCP configuration is always `mcp.json` at the plugin
root. Neither path is a manifest property. A schema pass is not a live OAuth or listing check.

For a version upgrade, download both schemas, review the specification changes, update their
identifiers in the generator and record the new checksums here. Do not edit the schema to make a
build pass.
