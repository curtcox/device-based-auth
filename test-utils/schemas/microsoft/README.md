# Microsoft package schemas

Downloaded 2026-12-02 from Microsoft's canonical URLs. These are offline fixtures for
`scripts/plugin-schemas.test.js`, validated with Ajv's draft-04 implementation and URI formats.

| Fixture | Upstream | SHA-256 of downloaded bytes |
|---------|----------|-----------------------------|
| `teams-v1.30` | [Teams 1.30](https://developer.microsoft.com/json-schemas/teams/v1.30/MicrosoftTeams.schema.json) | `dfc85799e94527a16a622988620c82de1f58e790f97001e5e6bbe37fcf6846df` |
| `declarative-agent-v1.6` | [Declarative agent 1.6](https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.6/schema.json) | `1eb7caa1718fab640d0fb362fd914cb25a0ad076fb8361dd93c9f03b97d95dbf` |
| `copilot-plugin-v2.4` | [Plugin 2.4](https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json) | `ea3016aa4917e1b714454a6a7be9444f8aa7a1923cba0a42343a6fd234a0eb00` |

Values are unchanged; whitespace is normalized to two-space indentation and LF. The Teams
schema exceeds the 64 KiB data limit, so its top-level `properties` and `definitions` maps are
stored in separate files. The test joins those maps back onto `teams-v1.30.schema.json` before
compiling; internal references keep their original meaning. No limits or schema rules are removed.

When upgrading, fetch the corresponding versioned URLs, review their differences, split Teams
the same way and update these checksums and the generator's schema identifiers together. Do not
edit a schema to make a package pass. These checks cover manifest syntax and package references;
Agents Toolkit validation, the registered OAuth connection and hosted Copilot execution remain
separate checks.

Dynamic MCP discovery also needs `functions: []` and `run_for_functions: ["*"]`, per Microsoft's
[discovery guidance](https://learn.microsoft.com/en-us/plugins/plugin-mcp-apps-troubleshooting).
The schema permits omitting these, so a semantic check keeps them explicit in the generated build.
