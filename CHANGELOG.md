# Changelog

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
