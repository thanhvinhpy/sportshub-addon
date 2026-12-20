const boxing = ['boxing', 'Boxing', '🥊'];

export const optionalSports = [
  ['snooker', 'Snooker', '🎱'], ['darts', 'Darts', '🎯'],
  ['cricket', 'Cricket', '🏏'], ['bowling', 'Bowling', '🎳'],
  ['volleyball', 'Volleyball', '🏐'], ['golf', 'Golf', '⛳'],
  ['cycling', 'Cycling', '🚴'], ['lacrosse', 'Lacrosse', '🥍'], boxing
];

const optionalSportIds = new Set(optionalSports.map(([id]) => id));

export const sports = [
  ['soccer', 'Soccer', '⚽'], ['football', 'American Football', '🏈'],
  ['basketball', 'Basketball', '🏀'], ['hockey', 'Hockey', '🏒'],
  ['baseball', 'Baseball', '⚾'], ['mma', 'Combat Sports', '🥊'], boxing,
  ['tennis', 'Tennis', '🎾'], ['motorsport', 'Motorsport', '🏎️'],
  ['rugby', 'Rugby', '🏉'], ...optionalSports.filter(row => row !== boxing), ['other', 'Other Sports', '🏅'],
  ['winter', 'Winter Sports', '⛷️'], ['extreme', 'Extreme Sports', '🛹']
];

const extraSports = {
  winter: 'Skiing, snowboarding, curling, and other winter events',
  extreme: 'Skateboarding, BMX, and other action sports'
};

const leaguesBySport = {
  soccer: [
    ['premier_league', 'Premier League'], ['la_liga', 'La Liga'], ['serie_a', 'Serie A'],
    ['bundesliga', 'Bundesliga'], ['ligue_1', 'Ligue 1'], ['champions_league', 'UEFA Champions League']
  ],
  football: [['nfl', 'NFL'], ['ncaa_football', 'NCAA Football']],
  basketball: [['nba', 'NBA'], ['wnba', 'WNBA'], ['ncaa_basketball', 'NCAA Basketball']],
  hockey: [['nhl', 'NHL'], ['pwhl', 'PWHL']],
  baseball: [['mlb', 'MLB']],
  mma: [['ufc', 'UFC'], ['pfl', 'PFL']],
  tennis: [['atp', 'ATP Tour'], ['wta', 'WTA Tour'], ['grand_slams', 'Grand Slam Tennis']],
  motorsport: [['f1', 'Formula 1'], ['motogp', 'MotoGP'], ['nascar', 'NASCAR']],
  rugby: [['six_nations', 'Six Nations'], ['autumn_nations', 'Autumn Nations'], ['urc', 'United Rugby Championship']],
  extreme: [['x_games', 'X Games']]
};

export const lowerSoccerLeagues = [
  ['efl_championship', 'EFL Championship', /^(?:(?:english |england |efl |sky bet )*)(?:league )?championship$/, 'eng.2'],
  ['efl_league_one', 'EFL League One', /^(?:(?:english |england |efl |sky bet )*)league (?:one|1)$/, 'eng.3'],
  ['efl_league_two', 'EFL League Two', /^(?:(?:english |england |efl |sky bet )*)league (?:two|2)$/, 'eng.4'],
  ['national_league', 'National League', /^(?:(?:english |england |efl |sky bet )*)national league$/, 'eng.5'],
  ['national_league_north', 'National League North', /^(?:(?:english |england |efl )*)national league north$/],
  ['national_league_south', 'National League South', /^(?:(?:english |england |efl )*)national league south$/],
  ['bundesliga_2', '2. Bundesliga', /^(?:(?:german |germany )?(?:2 bundesliga|bundesliga 2))$/, null, 'bl2'],
  ['liga_3', '3. Liga', /^(?:german |germany )?3 liga$/, null, 'bl3'],
  ['serie_b', 'Serie B', /^(?:italian |italy )?serie b$/, 'ita.2'],
  ['serie_c', 'Serie C', /^(?:italian |italy )?serie c(?: group [abc])?$/],
  ['la_liga_2', 'La Liga 2', /^(?:spanish |spain )?(?:la liga 2|laliga 2|segunda division|laliga hypermotion)$/, 'esp.2'],
  ['ligue_2', 'Ligue 2', /^(?:french |france )?ligue 2$/, 'fra.2'],
  ['eerste_divisie', 'Eerste Divisie', /^(?:dutch |netherlands )?(?:eerste divisie|keuken kampioen divisie)$/],
  ['liga_portugal_2', 'Liga Portugal 2', /^(?:portuguese |portugal )?(?:liga portugal 2|segunda liga)$/],
  ['scottish_championship', 'Scottish Championship', /^(?:scottish |scotland )championship$/, 'sco.2']
];
export const uefaSoccerLeagues = [
  ['europa_league', 'UEFA Europa League', /^(?:uefa )?europa league$/, 'uefa.europa'],
  ['conference_league', 'UEFA Conference League', /^(?:uefa )?(?:europa )?conference league$/, 'uefa.europa.conf']
];

export const catalogs = [
  { id: 'live_now', name: '🔴 Live Now', extra: [{ name: 'genre', isRequired: false }] },
  { id: 'upcoming_today', name: 'Upcoming Today', extra: [] },
  ...sports.flatMap(([sport, name, icon]) => [
    { id: `sport_${sport}`, name: `${icon} ${name}`, extra: [], sport, optional: optionalSportIds.has(sport), extraSport: extraSports[sport] },
    ...(leaguesBySport[sport] || []).map(([id, league]) => ({
      id: `league_${id}`, name: `${icon} ${league}`, extra: [], sport, league
    }))
  ]),
  ...[...lowerSoccerLeagues, ...uefaSoccerLeagues].map(([key, league]) => ({
    id: 'league_' + key, name: '⚽ ' + league, extra: [], sport: 'soccer', league
  })),
  { id: 'sport_soccer_arabian', name: '⚽ Arabian Soccer Leagues', extra: [], sport: 'soccer', optional: true,
    group: 'arabian_soccer', extraSport: 'Saudi Pro League and supported leagues across the Arabian Peninsula' }
];

export const standardCatalogs = catalogs.filter(catalog => !catalog.league && !catalog.optional);

export function currentCatalogId(id) {
  return id === 'league_fis_world_cup' ? 'sport_winter' : id;
}

export function expandCatalogIds(ids) {
  return ids.flatMap(id => id === 'sport_soccer_lower'
    ? lowerSoccerLeagues.map(([key]) => 'league_' + key)
    : [currentCatalogId(id)]);
}

export function enabledCatalogs(value = '') {
  const selected = new Set(expandCatalogIds(String(value).split(',').map(id => id.trim())));
  const matches = catalogs.filter(catalog => selected.has(catalog.id));
  return matches.length ? matches : standardCatalogs;
}
