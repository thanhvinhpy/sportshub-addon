# Changelog

## 0.5.1

- Recognize UEFA Conference League and Europa League matches as soccer, including the former Europa Conference League name. Route them to their matching league catalogs. Hide generic NBA channel cards without a matchup while keeping named games.

## 0.5.0

- Added support for catalog pagination, genre and search parameters. Requests beyond the complete first page return an empty list without fetching the schedule again.
- Shortened event links while retaining support for saved v1 cards.
- Improved Live Now during slow provider responses and short outages. Concurrent schedule requests can share a fetch when the underlying feeds and dates match.
- Filter streams by language before removing duplicates. Repeated source IDs no longer displace alternative sources. Scheduled cards opened after kickoff can discover live options.
- Added aggregate hosted activity and diagnostics. Hosted operators should apply D1 migrations 0007 and 0008 before upgrading. Self-hosted installs do not need D1.

## 0.4.9

- Serve recent verified Live Now results while refreshing sources in the background. This reduces Home timeouts on NuvioTVOS and phones.
- With verification enabled, limit the initial wait for live checks to the remaining portion of six seconds. On a cold start Live Now may be empty until checks complete. The next catalog request can pick up the results.

## 0.4.8

- Show the identified sport in Other Sports details, including handball, floorball, and table tennis. Route pro wrestling to Combat Sports.
- Recognize translated team names so duplicate listings can share a card and keep their stream options.
- Filter MLB Network programming out of live baseball listings.
- Reuse the same verified live results for Live Now, sport catalogs, and the optional self-hosted manifest filter for empty rows.
- When playable-stream verification is enabled, use broadcast windows for shows backed only by TV channel feeds. TNA iMPACT! follows its AMC window, and scoreboard-confirmed games can continue to use channel feeds.

## 0.4.7

- Live Now waits for the full schedule and foreground playable-stream checks when scoreboard stream verification is enabled. Games without a confirmed playable stream stay hidden.
- Empty Live Now results use a short internal cache and ask the client to skip caching them.

## 0.4.6

- Add an optional minimum stream resolution and a separate option to keep streams with unknown resolution.
- Replace Lower Soccer Leagues with individual catalogs and preserve existing selections. Add UEFA Europa League and Conference League catalogs.
- Supplement German soccer schedules with OpenLigaDB.
- Return zero items for empty catalogs so placeholder cards no longer keep empty rows visible.
- Preserve Cloudflare Worker variables when updating the existing self-hosted Worker.

## 0.4.5

- Add an optional Lacrosse catalog with its own artwork and ESPN scoreboard coverage for the NLL and PLL. Lacrosse listings now have a dedicated sport classification.
- Use ESPN’s PWHL scoreboard to confirm live status when the league schedule still shows a kickoff time. Live Now still requires a usable stream when stream checks are enabled.
- Restore missing fixtures for non-default time zones by requesting individual ESPN scoreboard dates. Upcoming Today still follows the selected time zone.
- Reduce Live Now CPU by reusing normalized team names, narrowing comparisons to plausible fixtures, and formatting kickoff times only for visible cards.
- Respect each user’s language settings when sorting streams. When English is preferred or selected, English audio appears first. Within each language group, higher resolutions appear before lower resolutions, with Verified breaking ties at the same resolution.


## 0.4.4

- Redesign event-detail backgrounds with team or promotion logos on the right and space for Nuvio controls on the left. Catalog posters keep their existing layout.

- Choose a 12-hour or 24-hour clock alongside the time zone. Existing settings keep the 12-hour format.
- Accept both TV and series event links for Android TV launchers. Existing TV catalogs keep their catalog type, and either event route uses the same stream lookup.
- Includes the Live Now CPU optimization previously published as a v0.4.3 maintenance build.

## 0.4.3

The v0.4.3 maintenance build on the main branch reduces Live Now CPU usage by narrowing fixture comparisons and reusing cached provider results before preparing matching data.

- Add a time zone picker to the hosted Sport-O-Hub setup and the self-hosted SportsHub wizard. Kickoff times and Upcoming Today use the selected zone, including daylight saving time. Existing installs default to America/New_York.
- Add Arabian Soccer Leagues as an optional soccer catalog, with a Saudi Pro League scoreboard feed and recognition for supported regional competitions when schedule or add-on data is available.
- Cache rendered PNG artwork across repeated requests, with separate entries for live and scheduled cards. The personal trial measured 0–1 ms of CPU on cache hits.
- Include the hosted AIOStreams getting-started guide, the English-only explanation, and first successful catalog-use tracking for hosted profiles.
- Label the self-hosted add-on SportsHub and the hosted add-on Sport-O-Hub. Both retain the existing add-on ID.

## 0.4.2

- Sport-O-Hub gets a new name and wordmark.
- The hosted beta generates a stable Nuvio install link from an AIOStreams manifest already configured with sports addons. Choose your rows and stream languages, and edit them anytime through your management link.
- Live Now and Upcoming Today appear first. League rows are grouped by sport, college football is classified more accurately, and generic NFL TV channel listings are filtered out.
- Optional rows and artwork cover Snooker, Darts, Cricket, Bowling, Volleyball, Golf, Cycling, and Boxing. Boxing sits under Combat Sports, and Winter Sports moves to More Sports with the separate FIS World Cup row retired.
- Live stream checks can hide events with no playable streams and restore them when a stream appears. Confirmed sources carry over when provider catalogs change.
- UFC matchup matching is more robust. Stream lookup checks all five supported addons, prioritizes the best available result from each, and detects more HLS resolutions while keeping streams with unknown quality.
- Language settings support English preferred, English only, any language, and custom selections that can include unknown language.
- Live Now can show confirmed events from a partial schedule, and stream lookup starts checking known sources sooner.

## 0.4.1

- Place team names directly beside their logos while keeping the larger badges on opposite sides of the card.
- Add Lower Soccer Leagues, Winter Sports, and Extreme Sports to the standard lineup. The setup wizard previews the selected rows and lets users turn each of the three off.

## 0.4.0

- Build every game catalog from schedules and scoreboards. Look up broadcasts when a game is opened.
- Add a Cricket catalog and schedule coverage. Add UFC, PFL, Formula 1, and MotoGP schedules, plus WhatSportsOn listings for rugby, volleyball, and combat sports in Upcoming Today.
- Share posted schedule snapshots and cache MotoGP calendar data. Reuse TheSportsDB pages and back off when rate-limited. Fixture diagnostics report cached and deferred calls.
- Add sport labels and color-coded card headers with line-art icons, larger text, and staggered team logos. Add dedicated artwork for cricket, golf, darts, snooker, cycling, athletics, alpine skiing, and handball.
- Simplify setup to three steps with optional catalog and language controls. Update the existing-Worker upgrade wizard for 0.4.0.

## 0.3.1

- Added StremVerse and Nebula Sports as optional AIOStreams sources. Nebula's live events follow SportsHub's existing sport and league filters. StremVerse can add streams to matched live games and can supply events corroborated by a live scoreboard.
- Removed HighFly from the addon, setup wizard, and AIOStreams template. The wizard and template now offer Nuvio Live Sports, CNCVerse, PenguPlay, StremVerse, and Nebula Sports.
- Added quality-first HLS checks. SportsHub checks eligible streams in parallel batches of six, ordered by advertised resolution and bitrate, until a batch passes or the check budget is reached. Successful checks appear first with **⚡ Verified**. Confirmed dead links are hidden, and inconclusive links remain available.
- Separated game-details backgrounds from catalog posters. Details use a centered league or promotion logo where available, with a text fallback. Matchup posters keep their existing artwork.
- Added opt-in stream diagnostics that report upstream result counts and external notices without exposing private manifest URLs.

### Updating an existing Worker

Use the [update wizard](https://reelhumann-glitch.github.io/sportshub/update.html) to update the same Cloudflare Worker and keep your Nuvio install link. To try the new sources, add their manifests to the AIOStreams configuration your Worker uses. If you previously configured a direct HighFly secret, you can remove `HIGHFLY_MANIFEST_URL` from that Worker.
