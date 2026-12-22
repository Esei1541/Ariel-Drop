import {
  DIALOGUE_BOOK,
  type AmbientPoolKey,
  type ArielExpression,
  type DayOfWeekKey,
  type DialogueActionKey,
  type DialogueEntry,
  type TimeOfDayKey,
} from '../assets/ariel';

/** The device registration lines are spoken by the desktop app only. */
export type WebDialogueAction = DialogueActionKey;

export const RECENT_DIALOGUE_HISTORY_LIMIT = 36;
export const MANY_FILES_THRESHOLD = 10;
export const STORAGE_HIGH_RATIO = 0.85;
export const HOLIDAY_WEIGHT = 0.5;

interface KstParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  weekdayIndex: number; // 0 = Sun, 1 = Mon, ..., 6 = Sat
}

interface LunarMonthDay {
  month: number;
  day: number;
  isLeap: boolean;
}

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const KST_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  weekday: 'short',
  hourCycle: 'h23',
});

const KST_LUNAR_FORMATTER = new Intl.DateTimeFormat('en-US-u-ca-chinese', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
});

export function getKstParts(date: Date): KstParts {
  const parts = KST_FORMATTER.formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let weekdayIndex = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'weekday') weekdayIndex = WEEKDAY_TO_INDEX[part.value] ?? 0;
  }

  return { year, month, day, hour, weekdayIndex };
}

export function getKstLunarMonthDay(date: Date): LunarMonthDay | null {
  try {
    const parts = KST_LUNAR_FORMATTER.formatToParts(date);
    let rawMonth = '';
    let day = 0;
    for (const part of parts) {
      if (part.type === 'month') rawMonth = part.value;
      else if (part.type === 'day') day = Number(part.value);
    }
    const isLeap = /bis/i.test(rawMonth);
    const month = Number.parseInt(rawMonth, 10);
    if (!Number.isFinite(month) || !Number.isFinite(day) || month < 1 || day < 1) {
      return null;
    }
    return { month, day, isLeap };
  } catch {
    return null;
  }
}

const DAY_OF_WEEK_KEYS: readonly DayOfWeekKey[] = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
];

export function getTimeOfDayPool(hour: number): TimeOfDayKey {
  if (hour >= 4 && hour <= 6) return 'dawn';
  if (hour >= 7 && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 17) return 'afternoon';
  if (hour >= 18 && hour <= 21) return 'evening';
  return 'night';
}

export function getDayOfWeekKey(weekdayIndex: number): DayOfWeekKey {
  return DAY_OF_WEEK_KEYS[weekdayIndex] ?? 'sun';
}

export function matchesDialogueCondition(entry: DialogueEntry, kst: KstParts): boolean {
  if (entry.times && entry.times.length > 0) {
    if (!entry.times.includes(getTimeOfDayPool(kst.hour))) return false;
  }
  if (entry.days && entry.days.length > 0) {
    if (!entry.days.includes(getDayOfWeekKey(kst.weekdayIndex))) return false;
  }
  return true;
}

export function getDayOfWeekPool(weekdayIndex: number): AmbientPoolKey {
  if (weekdayIndex === 0 || weekdayIndex === 6) return 'weekend';
  const workdays: AmbientPoolKey[] = [
    'weekend',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'weekend',
  ];
  return workdays[weekdayIndex] ?? 'weekend';
}

export function getSeasonPool(month: number): AmbientPoolKey {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

export function getHolidayPools(date: Date): AmbientPoolKey[] {
  const kst = getKstParts(date);
  const holidays: AmbientPoolKey[] = [];

  const mmdd = `${String(kst.month).padStart(2, '0')}-${String(kst.day).padStart(2, '0')}`;
  if (mmdd === '01-01') holidays.push('newyear');
  if (mmdd === '02-14') holidays.push('valentine');
  if (mmdd === '03-14') holidays.push('whiteday');
  if (mmdd === '04-01') holidays.push('aprilfools');
  if (mmdd === '10-31') holidays.push('halloween');
  if (mmdd === '11-11') holidays.push('pepero');
  if (mmdd === '12-24' || mmdd === '12-25') holidays.push('christmas');
  if (mmdd === '12-30' || mmdd === '12-31') holidays.push('yearend');

  const lunarToday = getKstLunarMonthDay(date);
  const tomorrowDate = new Date(date.getTime() + 24 * 60 * 60 * 1000);
  const lunarTomorrow = getKstLunarMonthDay(tomorrowDate);

  const isSeollal =
    (lunarToday !== null &&
      !lunarToday.isLeap &&
      lunarToday.month === 1 &&
      (lunarToday.day === 1 || lunarToday.day === 2)) ||
    (lunarTomorrow !== null &&
      !lunarTomorrow.isLeap &&
      lunarTomorrow.month === 1 &&
      lunarTomorrow.day === 1);
  if (isSeollal) holidays.push('seollal');

  const isChuseok =
    lunarToday !== null &&
    !lunarToday.isLeap &&
    lunarToday.month === 8 &&
    lunarToday.day >= 14 &&
    lunarToday.day <= 16;
  if (isChuseok) holidays.push('chuseok');

  return holidays;
}

function collectUniqueEntries(
  poolKeys: readonly AmbientPoolKey[],
  kst?: KstParts,
): DialogueEntry[] {
  const seen = new Set<string>();
  const combined: DialogueEntry[] = [];
  for (const key of poolKeys) {
    for (const entry of DIALOGUE_BOOK[key]) {
      if (kst && !matchesDialogueCondition(entry, kst)) continue;
      if (seen.has(entry.text)) continue;
      seen.add(entry.text);
      combined.push(entry);
    }
  }
  return combined;
}

export function buildHolidayCandidatePool(date: Date): DialogueEntry[] {
  const kst = getKstParts(date);
  return collectUniqueEntries(getHolidayPools(date), kst);
}

export function buildRegularAmbientCandidatePool(date: Date): DialogueEntry[] {
  const kst = getKstParts(date);
  return collectUniqueEntries(
    [
      getTimeOfDayPool(kst.hour),
      getDayOfWeekPool(kst.weekdayIndex),
      getSeasonPool(kst.month),
      'idle',
    ],
    kst,
  );
}

export function buildAmbientCandidatePool(date: Date): DialogueEntry[] {
  const kst = getKstParts(date);
  return collectUniqueEntries(
    [
      ...getHolidayPools(date),
      getTimeOfDayPool(kst.hour),
      getDayOfWeekPool(kst.weekdayIndex),
      getSeasonPool(kst.month),
      'idle',
    ],
    kst,
  );
}

export class DialogueEngine {
  private recentHistory: string[] = [];
  private lastText: string | null = null;
  private lastExpr: ArielExpression | null = null;
  private readonly historyLimit: number;
  private readonly rng: () => number;

  constructor(options: { historyLimit?: number; rng?: () => number } = {}) {
    this.historyLimit = options.historyLimit ?? RECENT_DIALOGUE_HISTORY_LIMIT;
    this.rng = options.rng ?? Math.random;
  }

  getRecentHistory(): readonly string[] {
    return this.recentHistory;
  }

  pickAmbient(date: Date = new Date()): DialogueEntry {
    const holidayEntries = buildHolidayCandidatePool(date);
    const regularEntries = buildRegularAmbientCandidatePool(date);
    return this.pickFromPreferredAndRegular(holidayEntries, regularEntries);
  }

  pickAction(action: WebDialogueAction): DialogueEntry {
    const pool = DIALOGUE_BOOK.actions[action];
    if (!pool || pool.length === 0) {
      return this.pickFromPool(DIALOGUE_BOOK.idle);
    }
    return this.pickFromPool(pool);
  }

  private pickFromPreferredAndRegular(
    preferred: readonly DialogueEntry[],
    regular: readonly DialogueEntry[],
  ): DialogueEntry {
    const recentSet = new Set(this.recentHistory);
    const rawFreshPreferred = preferred.filter((entry) => !recentSet.has(entry.text));
    const rawFreshRegular = regular.filter((entry) => !recentSet.has(entry.text));

    let freshPreferred = rawFreshPreferred;
    let freshRegular = rawFreshRegular;
    if (this.lastExpr === 'yandere') {
      const nonYanderePreferred = rawFreshPreferred.filter((entry) => entry.expr !== 'yandere');
      const nonYandereRegular = rawFreshRegular.filter((entry) => entry.expr !== 'yandere');
      if (nonYanderePreferred.length > 0 || nonYandereRegular.length > 0) {
        freshPreferred = nonYanderePreferred;
        freshRegular = nonYandereRegular;
      }
    }

    let eligible: DialogueEntry[];
    if (freshPreferred.length > 0 && freshRegular.length > 0) {
      eligible = this.rng() < HOLIDAY_WEIGHT ? freshPreferred : freshRegular;
    } else if (freshPreferred.length > 0) {
      eligible = freshPreferred;
    } else if (freshRegular.length > 0) {
      eligible = freshRegular;
    } else {
      const merged = [...preferred, ...regular];
      return this.pickFromPool(merged);
    }

    const index = Math.min(eligible.length - 1, Math.floor(this.rng() * eligible.length));
    const chosen = eligible[index] ?? regular[0] ?? preferred[0] ?? { expr: 'default', text: '뭘 할래요?' };
    this.recordChoice(chosen);
    return chosen;
  }

  private applyExpressionFilter(entries: readonly DialogueEntry[]): DialogueEntry[] {
    if (this.lastExpr === 'yandere') {
      const nonYandere = entries.filter((entry) => entry.expr !== 'yandere');
      if (nonYandere.length > 0) {
        return nonYandere;
      }
    }
    return [...entries];
  }

  private pickFromPool(entries: readonly DialogueEntry[]): DialogueEntry {
    if (entries.length === 0) {
      return { expr: 'default', text: '뭘 할래요?' };
    }

    const recentSet = new Set(this.recentHistory);
    let eligible = entries.filter((entry) => !recentSet.has(entry.text));

    // When a small pool is exhausted by the 36-item window, fall back to the least
    // recently used candidates inside this pool while avoiding immediate repetition.
    if (eligible.length === 0) {
      const nonImmediate =
        entries.length > 1 && this.lastText !== null
          ? entries.filter((entry) => entry.text !== this.lastText)
          : [...entries];

      let oldestRank = Number.POSITIVE_INFINITY;
      for (const entry of nonImmediate) {
        const rank = this.recentHistory.lastIndexOf(entry.text);
        if (rank < oldestRank) oldestRank = rank;
      }
      eligible = nonImmediate.filter(
        (entry) => this.recentHistory.lastIndexOf(entry.text) === oldestRank,
      );
    }

    eligible = this.applyExpressionFilter(eligible);

    const index = Math.min(eligible.length - 1, Math.floor(this.rng() * eligible.length));
    const chosen = eligible[index] ?? entries[0]!;
    this.recordChoice(chosen);
    return chosen;
  }

  private recordChoice(entry: DialogueEntry): void {
    this.lastText = entry.text;
    this.lastExpr = entry.expr;
    this.recentHistory.push(entry.text);
    if (this.recentHistory.length > this.historyLimit) {
      this.recentHistory.splice(0, this.recentHistory.length - this.historyLimit);
    }
  }
}
