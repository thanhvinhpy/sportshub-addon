# SportsHub 0.5.1

![Sport-O-Hub](assets/sport-o-hub.png)

Sport-O-Hub brings live games, upcoming fixtures, and matchup artwork to Nuvio. Start with an AIOStreams manifest already configured with sports addons.

**[Try the hosted beta](https://sportshub-hosted-beta.sportshub-live.workers.dev/)** to choose your rows and stream languages and get a stable Nuvio install link.

**[Start Setup →](https://reelhumann-glitch.github.io/sportshub/)**

**[Update Sport-O-Hub →](https://reelhumann-glitch.github.io/sportshub/update.html)**

The wizard guides you through AIOStreams setup, optional catalog selection, Cloudflare deployment, and installation in Nuvio.

See the [0.5.1 changelog](CHANGELOG.md) and [hosted deployment instructions](hosted/README.md).

### Missing streams in Nuvio or seeing fewer on TV than on your phone?

Some Nuvio forks hide streams with unknown resolution. In Sport-O-Hub, choose **No minimum** and enable **Keep streams with unknown resolution**.

In BobSupra’s NuvioTVOS 3.5.7, open **Settings → Playback** and make these changes.

- Turn on **Preserve Addon Results & Order**.
- Set **Stream Sort** to **Default**.
- Turn off **Cached Only**.

Other forks may use different names. Look for options to keep the add-on’s original results, allow unknown quality and disable cached-only filtering. Reopen the event to refresh the list.

<details>
<summary>Manual browser setup and troubleshooting</summary>

## Deploy in your browser

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Freelhumann-glitch%2Fsportshub)

1. Click **Deploy to Cloudflare**, connect your GitHub account, and choose a Worker name.
2. Paste your configured AIOStreams manifest URL into `AIOSTREAMS_MANIFEST_URL` and click **Deploy**.
3. For custom catalogs, language preferences, or a time zone other than New York, add the wizard’s `SPORTHUB_CATALOGS`, `SPORTHUB_STREAM_LANGUAGES`, or `SPORTHUB_TIME_ZONE` values under **Workers & Pages → Settings → Variables and Secrets** as text variables. Save and deploy your changes.
4. Copy your Worker’s HTTPS address, append `/manifest.json`, and open it in your browser to check that it returns the Sport-O-Hub manifest.
5. In Nuvio, open **Settings → Addons → Add Addon**, paste the Sport-O-Hub manifest URL, and install it. Open **Live Now** or **Upcoming Today** to check the setup.

### Optional AIOStreams template

1. **Configure each addon first.** Open its own setup page, save the options you want, and copy its configured manifest URL. Repeat for every addon you plan to use.
2. Open the [raw AIOStreams template](https://raw.githubusercontent.com/reelhumann-glitch/sportshub/main/aiostreams-template.json). Use that URL for a template URL import. For a file import, save the raw page as `aiostreams-template.json` and select that file in the template picker.
3. Start a fresh sports configuration, paste at least one configured addon manifest into its matching field, and save. The template supplies its own addon list and preserves upstream stream labels.
4. Copy the new AIOStreams manifest URL into your Cloudflare `AIOSTREAMS_MANIFEST_URL` secret.

The template offers Nuvio Live Sports, CNCVerse, PenguPlay, StremVerse, and Nebula Sports. Sport-O-Hub applies its own sport, league, language, and playback filters. Install the Sport-O-Hub manifest in Nuvio to see the curated catalogs.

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

Sport-O-Hub advertises landscape cards. Team games use matchup artwork. Combat sports, motorsport, and other event-style listings use provider artwork when available, then a promotion logo or a generated title card. Card layout depends on your Nuvio client.

Game details use a separate background with a centered league or promotion logo. If a logo is unavailable, Sport-O-Hub centers the league or sport name.

SportsHub ranks streams by language preference and resolution. Verification breaks ties at the same resolution.

When you open a game, Sport-O-Hub checks HLS playlists on trusted hosts in batches of six using the same language and quality order. It works within a request budget. It caches verified and dead results for 30 seconds per Worker instance and drops URLs that return 404, 410, or non-playlist content. Unchecked and inconclusive streams stay available. Logo fallbacks are from Wikimedia Commons ([UFC](https://commons.wikimedia.org/wiki/File:UFC_Logo.svg), [WWE](https://commons.wikimedia.org/wiki/File:WWE_Official_Logo.svg), and [Formula 1](https://commons.wikimedia.org/wiki/File:Formula_One_logo.svg)).

## Sports metadata

Sport-O-Hub uses the built-in public TheSportsDB key for fixture metadata. The [official PWHL schedule](https://www.thepwhl.com/en/schedule) works without a key and feeds Upcoming Today, Hockey, and the optional PWHL catalog.

Sport-O-Hub shares a fixture snapshot across catalogs for 10 minutes at each Cloudflare edge location and can reuse up to six hours of recent fixtures when an upstream source fails. API-Sports data refreshes at most hourly per edge location when the cache is available. The artwork renderer can use team logos supplied by addons when a metadata logo is missing or fails to load.

All catalogs are built from schedules and scoreboards. Cricket has its own catalog and also appears in Live Now and Upcoming Today when the schedule has eligible fixtures. Live Now shows confirmed live fixtures and includes recently started fixtures for up to 20 minutes while their status is still pending. Sport-O-Hub looks up matching AIOStreams entries and available streams when you open a game, so a scheduled game can appear before a stream is available.

Self-hosted operators can set `SPORTHUB_CHECK_SCOREBOARD_STREAMS` and `SPORTHUB_CHECK_LIVE_ADDON_STREAMS` to `true` to check for playable streams before showing live listings. Set `SPORTHUB_HIDE_EMPTY_LEAGUES` to `true` to show league rows only when they have live or upcoming fixtures today. Set `SPORTHUB_FAST_RESPONSES` to `true` to enable the faster response paths.

Upcoming Today includes posted rugby, volleyball, and combat listings from WhatSportsOn. Set `SPORTHUB_POSTED_SCHEDULES=false` to disable this supplemental source.

Successful TheSportsDB pages are cached separately for 20 minutes. Sport-O-Hub fetches at most five pages at a time, pauses further TheSportsDB requests if a batch returns HTTP 429, and reuses recent pages during the pause. Fixture diagnostics count reused pages as `cached` and skipped requests as `deferred`.

- `/manifest.json` returns the install manifest.
- `/diagnostics/providers.json` reports source catalog status without returning manifest URLs. Add `?diagnostics=1` to a Sport-O-Hub stream endpoint to see counts before playlist checks.
- `npm test` runs the local tests.

For local development, copy `dev.vars.example` to `.dev.vars`, add your AIOStreams manifest URL, and run `npm run dev`. The included Atkinson Hyperlegible Next font license is in `assets/OFL.txt`.

</details>

German league fixture data from [OpenLigaDB](https://www.openligadb.de/) is licensed under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
