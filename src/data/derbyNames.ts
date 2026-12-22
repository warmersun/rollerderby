import type { BoutRoster, SkaterIdentity, SkaterRole, TeamPalette, TeamRoster } from '../types';

export const HOME_PALETTE: TeamPalette = {
  primary: '#e11d48',
  secondary: '#fbbf24',
  accent: '#fda4af',
  text: '#ffffff',
};

export const AWAY_PALETTE: TeamPalette = {
  primary: '#0284c7',
  secondary: '#38bdf8',
  accent: '#7dd3fc',
  text: '#ffffff',
};

interface TeamNameEntry {
  name: string;
  shortName: string;
}

const HOME_TEAM_NAMES: TeamNameEntry[] = [
  { name: 'Crimson Valkyries', shortName: 'VALK' },
  { name: 'Velvet Riot', shortName: 'RIOT' },
  { name: 'Scarlet Crash', shortName: 'SCRL' },
  { name: 'Ruby Wreckers', shortName: 'RUBY' },
  { name: 'Magenta Mayhem', shortName: 'MYHM' },
  { name: 'Flare Force', shortName: 'FLAR' },
];

const AWAY_TEAM_NAMES: TeamNameEntry[] = [
  { name: 'Cobalt Crushers', shortName: 'COBT' },
  { name: 'Electric Storm', shortName: 'STRM' },
  { name: 'Frostbite Fury', shortName: 'FRST' },
  { name: 'Neon Tide', shortName: 'TIDE' },
  { name: 'Azure Apex', shortName: 'AZUR' },
  { name: 'Voltage Vipers', shortName: 'VOLT' },
];

interface SkaterPreset {
  name: string;
  number: string;
}

const DERBY_SKATER_POOL: SkaterPreset[] = [
  { name: 'Juke Box', number: '42' },
  { name: 'Shatter Star', number: '88' },
  { name: 'Iron Ivy', number: '13' },
  { name: 'Apex Annie', number: '07' },
  { name: 'Blockbuster', number: '55' },
  { name: 'Crimson Comet', number: '19' },
  { name: 'Turbo Tess', number: '99' },
  { name: 'Bruise Springsteen', number: '75' },
  { name: 'Roller Coaster', number: '31' },
  { name: 'Knuckle Sandwich', number: '64' },
  { name: 'Whip Snap', number: '22' },
  { name: 'Slam Duncan', number: '23' },
  { name: 'Fierce Fiona', number: '11' },
  { name: 'Check Mate', number: '08' },
  { name: 'Pivot Queen', number: '44' },
  { name: 'Quadzilla', number: '90' },
  { name: 'Veloce Vix', number: '27' },
  { name: 'Bruise Lee', number: '72' },
  { name: 'Crash Bandi', number: '36' },
  { name: 'Riot Pearl', number: '14' },
  { name: 'Jam Slam', number: '18' },
  { name: 'Nitro Niki', number: '04' },
  { name: 'Brick Wall', number: '80' },
  { name: 'Velvet Viper', number: '66' },
  { name: 'Toe Stopper', number: '05' },
  { name: 'Hazard Kate', number: '51' },
  { name: 'Static Shock', number: '10' },
  { name: 'Disco Inferno', number: '77' },
  { name: 'Battering Ram', number: '49' },
  { name: 'Lightning Lou', number: '16' },
  { name: 'Thunder Belle', number: '33' },
  { name: 'Nova Blitz', number: '21' },
  { name: 'Phantom Drift', number: '09' },
  { name: 'Rumble Rose', number: '58' },
  { name: 'Sucker Punch', number: '62' },
  { name: 'Valkyrie Vic', number: '84' },
  { name: 'Wildcard Wren', number: '47' },
  { name: 'Zero Chill', number: '00' },
  { name: 'Atomic Alice', number: '92' },
  { name: 'Blaze Runner', number: '15' },
  { name: 'Cinder Block', number: '38' },
  { name: 'Delta Force', number: '29' },
  { name: 'Echo Boom', number: '71' },
  { name: 'Fury Road', number: '67' },
  { name: 'Glitch Girl', number: '404' },
  { name: 'Hyper Nova', number: '95' },
  { name: 'Kryptonite', number: '82' },
  { name: 'Maverick Mia', number: '12' },
];

const HAIR_COLORS = [
  '#1c1917',
  '#3b2314',
  '#6b3e26',
  '#b45309',
  '#eab308',
  '#dc2626',
  '#db2777',
  '#7c3aed',
  '#0284c7',
  '#0d9488',
  '#d4d4d8',
];

const SKIN_TONES = [
  '#f8d5c2',
  '#f1c29e',
  '#e0a880',
  '#c6865c',
  '#a5643c',
  '#7d492a',
  '#5c341d',
];

function createSeededRng(seed?: number): () => number {
  let state = (seed !== undefined ? seed : Math.floor(Math.random() * 0xffffffff)) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: readonly T[], rng: () => number): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function getRandomTeamPair(seed?: number): {
  home: TeamNameEntry;
  away: TeamNameEntry;
} {
  const rng = createSeededRng(seed);
  const home = HOME_TEAM_NAMES[Math.floor(rng() * HOME_TEAM_NAMES.length)];
  const away = AWAY_TEAM_NAMES[Math.floor(rng() * AWAY_TEAM_NAMES.length)];
  return { home, away };
}

function sanitizeUserNumber(raw: string | undefined): string {
  const cleaned = (raw ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 4);
  return cleaned.length > 0 ? cleaned : '01';
}

function sanitizeUserName(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 20);
  return trimmed.length > 0 ? trimmed : 'Star Chaser';
}

export function generateBoutRoster(
  userJammerName?: string,
  userNumber?: string,
  seed?: number,
): BoutRoster {
  const rng = createSeededRng(seed);
  const pair = getRandomTeamPair(Math.floor(rng() * 1_000_000));

  const resolvedUserName = sanitizeUserName(userJammerName);
  const resolvedUserNumber = sanitizeUserNumber(userNumber);

  const usedNames = new Set<string>([resolvedUserName.toLowerCase()]);
  const usedNumbers = new Set<string>([resolvedUserNumber.toUpperCase()]);

  const shuffledPool = shuffle(DERBY_SKATER_POOL, rng);
  let poolCursor = 0;

  const pickUniqueSkater = (): SkaterPreset => {
    while (poolCursor < shuffledPool.length) {
      const candidate = shuffledPool[poolCursor++];
      const nameKey = candidate.name.toLowerCase();
      const numKey = candidate.number.toUpperCase();
      if (!usedNames.has(nameKey) && !usedNumbers.has(numKey)) {
        usedNames.add(nameKey);
        usedNumbers.add(numKey);
        return candidate;
      }
    }
    // Fallback if pool ever exhausts
    let num = Math.floor(1 + rng() * 98);
    while (usedNumbers.has(String(num).padStart(2, '0'))) {
      num = (num % 99) + 1;
    }
    const numberStr = String(num).padStart(2, '0');
    usedNumbers.add(numberStr);
    const nameStr = `Blitzer ${numberStr}`;
    usedNames.add(nameStr.toLowerCase());
    return { name: nameStr, number: numberStr };
  };

  const roles: SkaterRole[] = ['jammer', 'pivot', 'blocker', 'blocker', 'blocker'];

  const buildTeam = (
    side: 'home' | 'away',
    teamInfo: TeamNameEntry,
    palette: TeamPalette,
  ): TeamRoster => {
    const skaters: SkaterIdentity[] = roles.map((role, idx) => {
      const isUser = side === 'home' && role === 'jammer';
      const preset = isUser
        ? { name: resolvedUserName, number: resolvedUserNumber }
        : pickUniqueSkater();

      const hairColor = HAIR_COLORS[Math.floor(rng() * HAIR_COLORS.length)];
      const skinTone = SKIN_TONES[Math.floor(rng() * SKIN_TONES.length)];

      // Subtle authentic build height variation: jammers slightly nimble, blockers sturdy
      const baseScale = role === 'jammer' ? 0.96 : role === 'pivot' ? 1.0 : 1.02;
      const heightScale = baseScale + (rng() - 0.5) * 0.08;

      return {
        id: `${side}_${role}_${idx}`,
        team: side,
        role,
        name: preset.name,
        number: preset.number,
        isUser,
        hairColor,
        skinTone,
        heightScale: Number(heightScale.toFixed(3)),
      };
    });

    return {
      side,
      name: teamInfo.name,
      shortName: teamInfo.shortName,
      palette: { ...palette },
      skaters,
    };
  };

  return {
    home: buildTeam('home', pair.home, HOME_PALETTE),
    away: buildTeam('away', pair.away, AWAY_PALETTE),
  };
}

export function getSuggestedDerbyNames(count = 6, seed?: number): SkaterPreset[] {
  const rng = createSeededRng(seed);
  return shuffle(DERBY_SKATER_POOL, rng).slice(0, count);
}
