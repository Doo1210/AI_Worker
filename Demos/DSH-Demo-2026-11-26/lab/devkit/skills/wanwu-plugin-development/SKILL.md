---
name: wanwu-plugin-development
description: Use when creating, changing, testing, checking or publishing a Wanwu (万悟) enterprise plugin, i.e. a DSH plugin package that reads or writes enterprise data through the wanwuEnterprise service, provides tools to the agent, or is meant for the Wanwu plugin market. Also use inside DSH creator mode when the user asks for a plugin that touches enterprise data.
---

# Wanwu enterprise plugins

A Wanwu plugin is an ordinary DSH plugin package (an npm package whose `package.json` has `dsh.bundle.patch`) that contains Cordis plugins. The platform adds a `wanwu` field for review and market display, and governs distribution: publish → dependency scan → platform review → tenant enables per role → user installs from the market. Personal plugins (made in DSH creator mode for the user's own Host) follow the same code rules but are never published as-is.

## Commands (run in the plugin directory)

| Command | Purpose |
|---|---|
| `npx wanwu-plugin check` | The platform's dependency-scan rules plus local package checks. Fix every `critical`/`high` finding; the platform cannot approve a version that has one. |
| `npm test` | `node --test`: starts a real DSH Host on this machine with the plugin and a mock `wanwuEnterprise`, invokes tools through the DSH tool pipeline. |
| `npx wanwu-plugin dev` | Keep a dev Host running; then `npx wanwu-plugin invoke <tool> '<json args>' [--subagent] [--as user@org]`, `npx wanwu-plugin calls`, `npx wanwu-plugin audit`. |
| `npx wanwu-plugin users` | The synthetic directory used in platform mode: tenants, organization tree, users and their roles. |
| `npx wanwu-plugin inspect [provider method '<json input>']` | Read-only DSH runtime API lookup (Service, Event, Config, Tool). Use it instead of guessing DSH service methods. Enterprise services (`wanwuEnterprise`, services from other Wanwu plugins) are not in this catalog; their contracts are below or in the providing plugin's README. |
| `npx wanwu-plugin pack` | `check`, then `npm pack`. Publishing is `npm publish --registry <platform registry>`. |

Restart `dev` after changing code; fixtures (`dev/fixtures.json`) are re-read on every request.

Two data modes, set in `wanwu-dev.json`:

- **Static** (default): `dev/fixtures.json` maps `"METHOD /path"` to a response. Fast, but no identity or authorization.
- **Platform** (`"platform": true`, `"identity": { "user": "li", "org": "factory-1" }`): starts the real enterprise service and a simulated Wanwu `/v1` and DES on this machine. Every call carries a signed short-lived credential for the chosen user and organization; the enterprise service checks it against the live directory and authorizes; wrapped systems decide visibility themselves. Use it for anything that depends on who the user is. In tests pass `{ as: { user, org } }` to `host.invoke` to switch identity for one call, and use `host.platform.updateUser(id, { status: 'disabled' })` to test a disabled user. Routes written in fixtures still take precedence in platform mode.

The interface contract (credential, organization context, error codes, endpoints, synthetic data) is in `docs/企业服务接口.md` of the platform design repository.

## Package rules (enforced by the scan)

- Name inside a platform scope (`@wanwu/` for the platform, the publisher's assigned scope for third parties). Bump `version` for every change; published versions are immutable and each new version is reviewed again.
- `@deepseek-ai/*` packages only as **optional** `peerDependencies` (DSH supplies them). `dependencies` may only name packages in platform scopes, with registry version ranges. No other npm packages: the platform registry does not proxy the public registry.
- No `preinstall`/`install`/`postinstall`/`prepare` scripts, no `bundleDependencies`. Ship built JavaScript in `lib/`; `files` lists only `lib`, `locale`, `cordis.patch.yml`.
- `wanwu.title`, `wanwu.description` (zh and en), `wanwu.category` (`knowledge`, `device`, `connector`, `report`), `wanwu.publisher` (`{ name, type: 'platform' | 'third-party' }`), `locale/zh.json` and `locale/en.json` with `meta.title`/`meta.description`.
- `engines.dsh` states the supported DSH range.

## Code rules

```js
import { defineTool } from '@deepseek-ai/dsh-tools';
export const name = 'wanwu-example';                 // same as the row id in cordis.patch.yml
export const inject = ['tools', 'wanwuEnterprise'];  // missing service → plugin stays pending, no error
export function apply(ctx, config) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_example_list',                      // prefix: wanwu_ for platform plugins, the publisher's prefix otherwise
    description: 'What it returns, when to use it, what "not found" means.',
    parameters: { id: { type: 'string', required: true, description: '…' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: (args, exec) => ctx.wanwuEnterprise.request(`/v1/resources/${encodeURIComponent(args.id)}`),
  })), 'register example tool');
}
```

- Wrap every registration in `ctx.effect` so disable, uninstall and hot reload undo it. Read settings from `apply(ctx, config)`, never from `process.env`.
- Enterprise data goes only through `ctx.wanwuEnterprise`. It acts as the current user in the current organization; the enterprise service authorizes every call. Never read `WANWU_HOST_SECRET` or other credentials from the environment, never call the gateway yourself, never embed secrets.
- Keep tool results small: return summaries and the few records the model needs.
- To offer a capability to other plugins: `ctx.provide('wanwuSomething', api)`; document its methods in the README, because the DSH inspect catalog does not list it. To use one: add it to `inject` and add the providing package to `dependencies`.
- Customer intranet systems: call them with plain `fetch`. The Host's proxy routes them through the tenant egress proxy; a 403 means the address is not on the tenant allow-list — tell the user to ask the tenant administrator. Do not bypass the proxy.
- `wanwu.readOnlyTools` lists the tools a sub-agent may call. List only tools that change nothing anywhere (no writes, deletes, messages, external actions). A sub-agent's enterprise writes are also refused by its read-only credential (`AGENT_READ_ONLY`), but intranet calls have no such backstop.

### `wanwuEnterprise` contract

| Method | Meaning |
|---|---|
| `request(path, { method = 'GET', body })` | Calls the enterprise service. Resolves to the JSON body; rejects with an error that has `status` and `code` (`NOT_FOUND` for missing or invisible resources, `FORBIDDEN`, `AGENT_READ_ONLY`). |
| `whoami()` | `{ userId, tenantId, orgId, role }` of the Host's user in the current organization. |
| `list()`, `read(id)`, `write(id, content)` | Shortcuts for `/v1/resources`. |
| `upstream(system, path, { method, body })` | Calls an existing business system (`wanwu`, `des`) through the platform adapter as the current user. Resolves to the system's raw response (Wanwu: `{ code, msg, data }`, check `code`); streaming endpoints return `{ events }`. Only routes registered in the adapter work; others fail with `UPSTREAM_ROUTE_NOT_ALLOWED`. |

### Wrapping an existing service

- Never put a Wanwu/DES account, JWT, API key or service token in the plugin, and never send `x-user-id`/`x-org-id` yourself: the adapter fills identity from the verified credential.
- Each endpoint the plugin needs must be registered in the platform adapter (`enterprise/upstreams.js` in the prototype) with its kind: `read`, or `write` for anything that changes state or costs money (runs, conversations, orders). `write` endpoints are refused for sub-agents and read-only delegated tasks, so do not list tools that call them in `readOnlyTools`. Mention new registrations in the review request.
- When migrating code that already talks to the system (for example the wanwu-dsh demo), keep its business logic and replace only the client: a small `upstreamClient(ctx.wanwuEnterprise, 'wanwu')` with the old method names is enough (see `wanwu-plugins/packages/kb/lib/upstream.js`).
- Visibility belongs to the wrapped system. Do not filter results by organization in the plugin; test visibility in platform mode with several identities instead.

## Workflow

1. Clarify the tool behavior and the enterprise endpoints it needs. Put sample responses in `dev/fixtures.json` (`routes: { "GET /v1/path/:id": body | { status, body } }`).
2. Write `lib/index.js`, update `package.json` (`wanwu.*`, `readOnlyTools`) and `locale/*.json`.
3. Extend `test/plugin.test.mjs`: one call per tool, one error case from fixtures, and a `{ asSubagent: true }` call for each read-only tool and for one write tool (expect `guard: true`).
4. `npx wanwu-plugin check` until no `critical`/`high` findings, then `npm test`. The checker resolves conditional `exports` using Node's import rules without evaluating the plugin. An unresolved/missing entry or failed `npm pack --dry-run` blocks the check; fix the cause before packing.
5. Report what the tools do, check and test results, and anything not verified (for example intranet access, which needs the tenant egress proxy).

For Web UI (client) plugins, Config schemas and DSH extension points, read DSH's own `cordis-plugin-development` skill (shipped in `@deepseek-ai/dsh-agent-preset/skills/`; `npx wanwu-plugin docs` prints its path) and use `inspect`.

## Inside DSH creator mode

The result installs only into the user's own Host as a personal plugin. Do not use a platform scope (`@wanwu/`, publisher scopes) for its name: the platform removes local packages with platform-scope names, and personal plugins' `readOnlyTools` are not trusted. To share a personal plugin with others, hand its source directory (`.dsh-created-plugins/<id>` in the workspace) to a developer, who renames it into a platform scope and publishes it through review.
