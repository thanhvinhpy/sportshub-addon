# SportsHub 0.4.1

SportsHub is a self-hosted sports addon for Nuvio that shows live games, upcoming fixtures, and matchup artwork. It uses one AIOStreams manifest URL. To use multiple sports addons, combine them in the same AIOStreams configuration.

**[Start Setup →](https://reelhumann-glitch.github.io/sportshub/)**

**[Update SportsHub →](https://reelhumann-glitch.github.io/sportshub/update.html)**

The wizard guides you through AIOStreams setup, optional catalog selection, Cloudflare deployment, and installation in Nuvio.

See the [0.4.0 changelog](CHANGELOG.md) for schedule sources, cricket, game cards, and setup improvements.

<details>
<summary>Manual browser setup and troubleshooting</summary>

## Deploy in your browser

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Freelhumann-glitch%2Fsportshub)

1. Click **Deploy to Cloudflare**, connect your GitHub account, and choose a Worker name.
2. Paste your configured AIOStreams manifest URL into `AIOSTREAMS_MANIFEST_URL` and click **Deploy**.
3. For custom catalogs or language preferences, add the wizard’s `SPORTHUB_CATALOGS` or `SPORTHUB_STREAM_LANGUAGES` values under **Workers & Pages → Settings → Variables and Secrets** as text variables. Save and deploy your changes.
4. Copy your Worker’s HTTPS address, append `/manifest.json`, and open it in your browser to check that it returns the SportsHub manifest.
5. In Nuvio, open **Settings → Addons → Add Addon**, paste the SportsHub manifest URL, and install it. Open **Live Now** or **Upcoming Today** to check the setup.

### Optional AIOStreams template

1. **Configure each addon first.** Open its own setup page, save the options you want, and copy its configured manifest URL. Repeat for every addon you plan to use.
2. Open the [raw AIOStreams template](https://raw.githubusercontent.com/reelhumann-glitch/sportshub/main/aiostreams-template.json). Use that URL for a template URL import. For a file import, save the raw page as `aiostreams-template.json` and select that file in the template picker.
3. Start a fresh sports configuration, paste at least one configured addon manifest into its matching field, and save. The template supplies its own addon list and preserves upstream stream labels.
4. Copy the new AIOStreams manifest URL into your Cloudflare `AIOSTREAMS_MANIFEST_URL` secret.

The template offers Nuvio Live Sports, CNCVerse, PenguPlay, StremVerse, and Nebula Sports. SportsHub applies its own sport, league, language, and playback filters. Install the SportsHub manifest in Nuvio to see the curated catalogs.

If you see `JSON.parse: unexpected character at line 1 column 1`, check that your file opens as JSON beginning with `{`. GitHub's regular file preview is an HTML page. Use the raw link above to get the JSON.

The template was built from scratch with blank inputs. It contains no existing manifest URLs, configuration identifiers or account credentials.


</details>

<details>
<summary>Terminal setup and technical details</summary>

## Terminal setup

You’ll need Node.js 22.12 or newer, a Cloudflare Workers account, and a configured AIOStreams manifest URL. Extract the ZIP and open a terminal in the extracted folder. In Windows PowerShell, use `npm.cmd` if `npm` is blocked by your execution policy.

```sh
npm ci
node setup.mjs
```

The setup opens Cloudflare login, deploys the Worker, and prompts for your AIOStreams manifest URL using Wrangler’s secret input. If Wrangler asks you to choose an account, select the same account throughout. Add `/manifest.json` to the HTTPS Worker URL that Wrangler prints and install it in Nuvio.

The Worker uses the default `workers.dev` route and needs no paid bindings or custom domain. If your account already has a Worker named `sportshub-addon`, change `name` in `wrangler.toml` before running setup to create a separate deployment.

## Manual setup and checks

Install dependencies with `npm ci`, sign into your own account with `npx wrangler login`, run `npm run deploy`, then set your AIOStreams manifest using `npx wrangler secret put AIOSTREAMS_MANIFEST_URL`. On Windows PowerShell, use `npx.cmd` if needed.

## Artwork and stream checks

SportsHub advertises landscape cards. Team games use matchup artwork. Combat sports, motorsport, and other event-style listings use provider artwork when available, then a promotion logo or a generated title card. Card layout depends on your Nuvio client.

Game details use a separate background with a centered league or promotion logo. If a logo is unavailable, SportsHub centers the league or sport name.

SportsHub checks HLS playlists on trusted hosts in parallel batches of six when you open a game. It prioritizes advertised resolution, then bitrate, and continues until a batch contains a verified stream, all eligible playlists have been checked, or it reaches 24 new checks. It caches verified and dead results for 30 seconds per Worker instance, lists verified playlists first, and drops URLs that return 404, 410, or non-playlist content. Unchecked and inconclusive streams stay available. Logo fallbacks are from Wikimedia Commons ([UFC](https://commons.wikimedia.org/wiki/File:UFC_Logo.svg), [WWE](https://commons.wikimedia.org/wiki/File:WWE_Official_Logo.svg), and [Formula 1](https://commons.wikimedia.org/wiki/File:Formula_One_logo.svg)).

## Sports metadata

SportsHub uses the built-in public TheSportsDB key for fixture metadata. The [official PWHL schedule](https://www.thepwhl.com/en/schedule) works without a key and feeds Upcoming Today, Hockey, and the optional PWHL catalog.

All catalogs are built from schedules and scoreboards. Cricket has its own catalog and also appears in Live Now and Upcoming Today when the schedule has eligible fixtures. Live Now requires a live status from a schedule source. SportsHub looks up matching AIOStreams entries and available streams when you open a game, so a scheduled game can appear before a stream is available.

Upcoming Today includes posted rugby, volleyball, and combat listings from WhatSportsOn. Set `SPORTHUB_POSTED_SCHEDULES=false` to disable this supplemental source.

SportsHub shares a fixture snapshot across catalogs for 10 minutes at each Cloudflare edge location and can reuse up to six hours of recent fixtures when an upstream source fails. API-Sports data refreshes at most hourly per edge location when the cache is available. The artwork renderer can use team logos supplied by addons when a metadata logo is missing or fails to load.

Successful TheSportsDB pages are cached separately for 20 minutes. SportsHub fetches at most five pages at a time, pauses further TheSportsDB requests if a batch returns HTTP 429, and reuses recent pages during the pause. Fixture diagnostics count reused pages as `cached` and skipped requests as `deferred`.

- `/manifest.json` returns the install manifest.
- `/diagnostics/providers.json` reports source catalog status without returning manifest URLs. Add `?diagnostics=1` to a SportsHub stream endpoint to see counts before playlist checks.
- `npm test` runs the local tests.

For local development, copy `dev.vars.example` to `.dev.vars`, add your AIOStreams manifest URL, and run `npm run dev`. The included Atkinson Hyperlegible Next font license is in `assets/OFL.txt`.

</details>
