# Microsoft package schemas

Downloaded 2026-12-02 from Microsoft's canonical URLs. These are offline fixtures for
`scripts/plugin-schemas.test.js`, validated with Ajv's draft-04 implementation and URI formats.

| Fixture | Upstream | SHA-256 of downloaded bytes |
|---------|----------|-----------------------------|
| `teams-v1.30` | [Teams 1.30](https://developer.microsoft.com/json-schemas/teams/v1.30/MicrosoftTeams.schema.json) | `dfc85799e94527a16a622988620c82de1f58e790f97001e5e6bbe37fcf6846df` |
| `declarative-agent-v1.9` | [Declarative agent 1.9](https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.9/schema.json) | `102abde77894ed0d30c5e097a1b17181a16527865fdcd2f824e2578799abd3a5` |
| `copilot-plugin-v2.4` | [Plugin 2.4](https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json) | `ea3016aa4917e1b714454a6a7be9444f8aa7a1923cba0a42343a6fd234a0eb00` |

Values are unchanged; whitespace is normalized to two-space indentation and LF. The Teams
schema exceeds the 64 KiB data limit, so its top-level `properties` and `definitions` maps are
stored in separate files. The test joins those maps back onto `teams-v1.30.schema.json` before
compiling; internal references keep their original meaning. No limits or schema rules are removed.

When upgrading, fetch the corresponding versioned URLs, review their differences, split Teams
the same way and update these checksums and the generator's schema identifiers together. Do not
edit a schema to make a package pass. These checks cover manifest syntax and package references;
Agents Toolkit local validation (including invalid-action and invalid-skill refusals) runs in
`test:plugin-hosts`; authenticated package checks, the registered OAuth connection and hosted
Copilot execution remain separate checks.

Dynamic MCP discovery also needs `functions: []` and `run_for_functions: ["*"]`, per Microsoft's
[discovery guidance](https://learn.microsoft.com/en-us/plugins/plugin-mcp-apps-troubleshooting).
The schema permits omitting these, so a semantic check keeps them explicit in the generated build.

Agent-scoped skills require declarative-agent schema 1.9 and `agent_skills` folder references.
They share the agent's MCP action; app-level `agentSkills` would expose them to Copilot Chat
outside that agent. See Microsoft's [skill packaging guide](https://learn.microsoft.com/en-us/plugins/build-declarative-agents-add-custom-skills).
