# Changelog

## 0.3.1

- Added StremVerse and Nebula Sports as optional AIOStreams sources. Nebula's live events follow SportsHub's existing sport and league filters. StremVerse can add streams to matched live games and can supply events corroborated by a live scoreboard.
- Removed HighFly from the addon, setup wizard, and AIOStreams template. The wizard and template now offer Nuvio Live Sports, CNCVerse, PenguPlay, StremVerse, and Nebula Sports.
- Added quality-first HLS checks. SportsHub checks eligible streams in parallel batches of six, ordered by advertised resolution and bitrate, until a batch passes or the check budget is reached. Successful checks appear first with **⚡ Verified**. Confirmed dead links are hidden, and inconclusive links remain available.
- Separated game-details backgrounds from catalog posters. Details use a centered league or promotion logo where available, with a text fallback. Matchup posters keep their existing artwork.
- Added opt-in stream diagnostics that report upstream result counts and external notices without exposing private manifest URLs.

### Updating an existing Worker

Use the [update wizard](https://reelhumann-glitch.github.io/sportshub/update.html) to update the same Cloudflare Worker and keep your Nuvio install link. To try the new sources, add their manifests to the AIOStreams configuration your Worker uses. If you previously configured a direct HighFly secret, you can remove `HIGHFLY_MANIFEST_URL` from that Worker.
