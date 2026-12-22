# Kampus

Connects AI agents (Claude, ChatGPT, Grok, Meta Muse, Manus and any other MCP client) to a student's or lecturer's own Moodle. One remote MCP server, any Moodle site that allows the official mobile app.

**Status:** stages 1-4 of the plan (connection, reading, writing, staff tools) work locally against Moodle 4.5 and 5.2. A trial runs on Vercel.

## How it works
1. The user adds `https://<host>/mcp` to their agent, which opens the connect page (OAuth 2.1, PKCE, dynamic registration).
2. They pick their Moodle, their role and what needs approval, log in to Moodle, and paste the link Moodle's app-launch page shows.
3. Kampus checks that the link was created for this attempt, and seals the Moodle key inside the OAuth tokens that the agent keeps.

**Nothing is stored.** There is no database. Connections, download links and approval codes are AES-256-GCM sealed values that expire (`src/seal.ts`). The trade-off: Kampus cannot revoke one connection. It ends after 90 days, when the agent forgets it, or when the user resets their key in Moodle (Preferences > Security keys).

| Part | Where |
|---|---|
| OAuth and connect pages | `src/oauth.ts` |
| What needs approval | `src/moodle/policy.ts` |
| Tools | `src/tools/` |
| Files, uploads, finishing a quiz | `src/files.ts` |
| Catalog of Moodle functions | `src/moodle/catalog.json` |
| Guide for agents (also a Claude skill) | `skills/kampus/SKILL.md` |

## Where it runs
- **Vercel** (the current trial): `vercel.json` runs `npm run build:vercel`, which bundles `src/node.ts` into one function. Vercel limits a request to 4.5 MB, so larger files cannot be uploaded through it.
- **Cloudflare Workers**: `wrangler.jsonc`, `npm run build`.
- **Any server with Node 22+**: the same handler behind an HTTPS proxy that sets `X-Forwarded-Proto` and `X-Forwarded-Host`.

All need the secret `KAMPUS_KEY` (`openssl rand -base64 32`).

Two optional settings:

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | The address users see when another site passes requests on, such as `https://example.com/apps/kampus`. That site must forward `/apps/kampus/{mcp,authorize,connect,finish,token,register}`, `/apps/kampus/{f,d,u,q}/*`, `/.well-known/oauth-authorization-server/apps/kampus` and `/.well-known/oauth-protected-resource/apps/kampus/mcp`, with the path unchanged. The app's own address keeps working. |
| `DESIGN_URL` | A folder with an `app.css` that is loaded on top of the plain look. That host may then also supply fonts and pictures. |

The connect page asks one question at a time; without scripts it is one ordinary form.

On Node, `src/node.ts` refuses to connect to private network addresses.

## Development
```sh
npm install
printf 'KAMPUS_KEY=%s\nDEV_ALLOW_LOCAL=1\n' "$(openssl rand -base64 32)" > .dev.vars
npm run dev
npm run typecheck && npm test && npm run build
```

### Tests against a real Moodle
Needs PHP 8.3, PostgreSQL with a `moodle`/`moodle` role that may create databases, a Moodle checkout, and PHPUnit somewhere (9.6 for Moodle 4.5, 11.5 for 5.2). The scripts drop and recreate the named database.
```sh
export PHPUNIT_AUTOLOAD=/path/to/vendor/autoload.php
export PLAYWRIGHT_FROM="$(npm root -g)/x.js"   # where Playwright is installed
php -S localhost:8405 -t /path/to/moodle       # PHP_CLI_SERVER_WORKERS=6; for 5.x serve its public/ folder
test/moodle/run.sh /path/to/moodle m405 8405 /path/to/data 9405
npm run build:vercel && KAMPUS_RUNTIME=node test/moodle/run.sh ...   # the same tests on the Vercel build
```

### Updating the function catalog
```sh
php scripts/dump-functions.php /path/to/moodle > new.json
node scripts/build-catalog.mjs older.json new.json
```

## Logs
Only the step and its status, such as `token 200` or `mcp 401`, to find where a connection stops. No address, user, client or content.

## Popular functions
Kampus counts only the public name of each Moodle function it calls, with no user, site or arguments (`src/stats.ts`). Functions that turn out to be popular become named tools in a later version.

## Known limits
- One connection cannot be revoked from the server (see above).
- An approval code can be reused for the identical request for 15 minutes.
- Approvals in the chat rely on the agent asking honestly. The submission and quiz pages need a click, but an agent that controls a browser or a shell could make it.
- Moodle returns the login link only to the official app's scheme by default, so the user has to copy it.
