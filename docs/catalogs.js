export const sports = [
  ['soccer', 'Soccer', '⚽'], ['football', 'American Football', '🏈'],
  ['basketball', 'Basketball', '🏀'], ['hockey', 'Hockey', '🏒'],
  ['baseball', 'Baseball', '⚾'], ['mma', 'Combat Sports', '🥊'],
  ['tennis', 'Tennis', '🎾'], ['motorsport', 'Motorsport', '🏎️'],
  ['rugby', 'Rugby', '🏉'], ['cricket', 'Cricket', '🏏'], ['other', 'Other Sports', '🏅'],
  ['winter', 'Winter Sports', '⛷️'], ['extreme', 'Extreme Sports', '🛹']
];

const extraSports = {
  winter: 'Skiing, snowboarding, curling, and other winter events',
  extreme: 'Skateboarding, BMX, and other action sports'
};

export const catalogs = [
  { id: 'live_now', name: '🔴 Live Now', extra: [{ name: 'genre', isRequired: false }] },
  { id: 'upcoming_today', name: 'Upcoming Today', extra: [] },
  ...sports.map(([id, name, icon]) => ({
    id: `sport_${id}`, name: `${icon} ${name}`, extra: [], sport: id, extraSport: extraSports[id]
  })),
  {
    id: 'sport_soccer_lower', name: '⚽ Lower Soccer Leagues', extra: [], sport: 'soccer',
    group: 'lower_soccer', extraSport: 'EFL Championship, League One, League Two, and other second or lower divisions'
  },
  ...[
    ['NBA', 'basketball', '🏀'], ['WNBA', 'basketball', '🏀'],
    ['NHL', 'hockey', '🏒'], ['PWHL', 'hockey', '🏒'],
    ['NFL', 'football', '🏈'], ['MLB', 'baseball', '⚾']
  ].map(([league, sport, icon]) => ({ id: `league_${league.toLowerCase()}`, name: `${icon} ${league}`, extra: [], sport, league }))
];

export const standardCatalogs = catalogs.filter(catalog => !catalog.league);

export function enabledCatalogs(value = '') {
  const selected = new Set(String(value).split(',').map(id => id.trim()));
  const matches = catalogs.filter(catalog => selected.has(catalog.id));
  return matches.length ? matches : standardCatalogs;
}
