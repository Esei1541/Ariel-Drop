import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../src/utils/format';
import { DIALOGUE_BOOK, type ArielExpression } from '../src/assets/ariel';
import {
  DialogueEngine,
  RECENT_DIALOGUE_HISTORY_LIMIT,
  buildAmbientCandidatePool,
  buildHolidayCandidatePool,
  getDayOfWeekPool,
  getHolidayPools,
  getSeasonPool,
  getTimeOfDayPool,
} from '../src/character/dialogueEngine';

describe('DialogueEngine and dialogues.json pool verification', () => {
  it('contains 1159 unique dialogue lines with valid expressions and zero forbidden punctuation', () => {
    const validExprs = new Set<ArielExpression>([
      'default',
      'smile',
      'surprised',
      'dumbfounded',
      'yandere',
      'sleepy',
    ]);
    const uniqueTexts = new Set<string>();
    let totalCount = 0;
    let yandereCount = 0;

    for (const [key, value] of Object.entries(DIALOGUE_BOOK)) {
      if (key === 'actions') {
        for (const list of Object.values(value)) {
          for (const item of list) {
            totalCount += 1;
            uniqueTexts.add(item.text);
            expect(validExprs.has(item.expr)).toBe(true);
            expect(item.text).not.toMatch(/[·•—–]/);
            if (item.expr === 'yandere') yandereCount += 1;
          }
        }
      } else if (Array.isArray(value)) {
        for (const item of value) {
          totalCount += 1;
          uniqueTexts.add(item.text);
          expect(validExprs.has(item.expr)).toBe(true);
          expect(item.text).not.toMatch(/[·•—–]/);
          if (item.expr === 'yandere') yandereCount += 1;
        }
      }
    }

    expect(totalCount).toBe(1160);
    expect(uniqueTexts.size).toBe(1159);
    expect(yandereCount / totalCount).toBeLessThan(0.03);
  });

  it('greets the delete mode with its own line', () => {
    expect(new DialogueEngine().pickAction('enterDeleteMode')).toEqual({
      expr: 'default',
      text: '비울 묶음을 골라요. 지우면 내가 다시 못 살려 내요.',
    });
  });

  it('resolves KST time-of-day, day-of-week, season, solar and lunar holidays accurately', () => {
    expect(getTimeOfDayPool(5)).toBe('dawn');
    expect(getTimeOfDayPool(9)).toBe('morning');
    expect(getTimeOfDayPool(14)).toBe('afternoon');
    expect(getTimeOfDayPool(19)).toBe('evening');
    expect(getTimeOfDayPool(2)).toBe('night');
    expect(getTimeOfDayPool(23)).toBe('night');

    expect(getDayOfWeekPool(0)).toBe('weekend');
    expect(getDayOfWeekPool(1)).toBe('monday');
    expect(getDayOfWeekPool(5)).toBe('friday');
    expect(getDayOfWeekPool(6)).toBe('weekend');

    expect(getSeasonPool(4)).toBe('spring');
    expect(getSeasonPool(7)).toBe('summer');
    expect(getSeasonPool(10)).toBe('autumn');
    expect(getSeasonPool(12)).toBe('winter');

    expect(getHolidayPools(new Date('2026-01-01T12:00:00+09:00'))).toContain('newyear');
    expect(getHolidayPools(new Date('2026-02-17T12:00:00+09:00'))).toContain('seollal');
    expect(getHolidayPools(new Date('2026-02-16T12:00:00+09:00'))).toContain('seollal');
    expect(getHolidayPools(new Date('2026-09-25T12:00:00+09:00'))).toContain('chuseok');
    expect(getHolidayPools(new Date('2026-12-25T12:00:00+09:00'))).toContain('christmas');
    expect(getHolidayPools(new Date('2026-12-31T23:30:00+09:00'))).toContain('yearend');
  });

  it('never repeats within the 36-line recent history window for ambient dialogue', () => {
    const engine = new DialogueEngine({ rng: () => 0.37 });
    const now = new Date('2026-12-18T14:00:00+09:00');
    const pool = buildAmbientCandidatePool(now);
    expect(pool.length).toBeGreaterThan(200);

    const seenInWindow: string[] = [];
    for (let i = 0; i < RECENT_DIALOGUE_HISTORY_LIMIT; i += 1) {
      const picked = engine.pickAmbient(now);
      expect(seenInWindow).not.toContain(picked.text);
      seenInWindow.push(picked.text);
    }
  });

  it('gracefully falls back to oldest items when a small action pool is exhausted', () => {
    const engine = new DialogueEngine({ rng: () => 0 });
    const poolSize = DIALOGUE_BOOK.actions.storageHigh.length;
    expect(poolSize).toBe(8);

    const firstCycle = Array.from({ length: poolSize }, () => engine.pickAction('storageHigh').text);
    expect(new Set(firstCycle).size).toBe(poolSize);

    // Must continue cycling without crashing or repeating the immediate last line
    const nextLine = engine.pickAction('storageHigh');
    expect(nextLine.text).toBeTruthy();
    expect(nextLine.text).not.toBe(firstCycle[firstCycle.length - 1]);
  });

  it('applies 50% holiday weighting on holidays while respecting recent history', () => {
    const christmas = new Date('2026-12-25T12:00:00+09:00');
    const christmasTexts = new Set(DIALOGUE_BOOK.christmas.map((entry) => entry.text));

    const holidayEngine = new DialogueEngine({ rng: () => 0.1 });
    expect(christmasTexts.has(holidayEngine.pickAmbient(christmas).text)).toBe(true);

    const regularEngine = new DialogueEngine({ rng: () => 0.9 });
    expect(christmasTexts.has(regularEngine.pickAmbient(christmas).text)).toBe(false);
  });

  it('never picks yandere expression twice in a row', () => {
    let seed = 1;
    const rng = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const engine = new DialogueEngine({ rng });
    const now = new Date('2026-12-18T14:00:00+09:00');

    let prevExpr: ArielExpression | null = null;
    for (let i = 0; i < 300; i += 1) {
      const picked = engine.pickAmbient(now);
      if (prevExpr === 'yandere') {
        expect(picked.expr).not.toBe('yandere');
      }
      prevExpr = picked.expr;
    }

    // Even when only a yandere line remains unused in a holiday pool and the previous
    // expression was already yandere, pickAmbient must defer to the non-yandere regular pool.
    const christmasNight = new Date('2026-12-25T22:00:00+09:00');
    const christmasNightPool = buildHolidayCandidatePool(christmasNight);
    const christmasNonYandereCount = christmasNightPool.filter(
      (entry) => entry.expr !== 'yandere',
    ).length;
    const christmasYandere = christmasNightPool.find((entry) => entry.expr === 'yandere');
    expect(christmasYandere).toBeDefined();

    // Find an action pool that contains a yandere entry to deterministically set lastExpr = 'yandere'.
    const actionKeyWithYandere = (
      Object.keys(DIALOGUE_BOOK.actions) as (keyof typeof DIALOGUE_BOOK.actions)[]
    ).find(
      (key) =>
        key !== 'androidPending' &&
        key !== 'androidApproved' &&
        DIALOGUE_BOOK.actions[key].some((entry) => entry.expr === 'yandere'),
    );
    expect(actionKeyWithYandere).toBeDefined();
    const actionPool = DIALOGUE_BOOK.actions[actionKeyWithYandere!];
    const actionYandereIdx = actionPool.findIndex((entry) => entry.expr === 'yandere');

    let nextRngValue = 0;
    const edgeEngine = new DialogueEngine({ rng: () => nextRngValue });
    for (let i = 0; i < christmasNonYandereCount; i += 1) {
      nextRngValue = 0;
      const picked = edgeEngine.pickAmbient(christmasNight);
      expect(picked.expr).not.toBe('yandere');
    }

    // Trigger yandere via the action pool so lastExpr becomes 'yandere' while christmas still
    // has its single unused yandere line left.
    nextRngValue = (actionYandereIdx + 0.01) / actionPool.length;
    const yandereLine = edgeEngine.pickAction(
      actionKeyWithYandere as Exclude<
        keyof typeof DIALOGUE_BOOK.actions,
        'androidPending' | 'androidApproved'
      >,
    );
    expect(yandereLine.expr).toBe('yandere');

    // Now rng = 0 would normally select the holiday pool (0 < 0.5), but it must defer to regular.
    nextRngValue = 0;
    const afterYandere = edgeEngine.pickAmbient(christmasNight);
    expect(afterYandere.expr).not.toBe('yandere');
    expect(afterYandere.text).not.toBe(christmasYandere!.text);
  });

  it('filters out mismatched time-of-day, day-of-week, and assumed-action lines in ambient pools', () => {
    const fridayMorning = new Date('2026-12-18T11:00:00+09:00');
    const fridayMorningTexts = new Set(buildAmbientCandidatePool(fridayMorning).map((e) => e.text));
    expect(fridayMorningTexts.has('금요일 오후쯤 되면 다들 표정이 조금씩 풀어지죠.')).toBe(false);
    expect(fridayMorningTexts.has('금요일 저녁 공기는 왠지 조금 더 가볍고 느긋해요.')).toBe(false);
    expect(fridayMorningTexts.has('창문에 성에가 낀 걸 보니 오늘 밤은 꽤 추운 모양이에요.')).toBe(false);
    expect(fridayMorningTexts.has('오후가 얼마 안 지난 것 같은데 벌써 밖이 깜깜해졌어요.')).toBe(false);
    expect(fridayMorningTexts.has('금요일은 아침부터 공기가 조금 다르게 느껴지죠. 기분 탓만은 아닐 거예요.')).toBe(true);

    const saturdayMorning = new Date('2026-12-19T09:30:00+09:00');
    const satTexts = new Set(buildAmbientCandidatePool(saturdayMorning).map((e) => e.text));
    expect(satTexts.has('일요일 저녁쯤 되면 괜히 마음이 조금 복잡해지죠. 아직 월요일은 아닌데요.')).toBe(false);
    expect(satTexts.has('토요일 저녁은 일주일 중에서 제일 느긋한 시간 같아요.')).toBe(false);
    expect(satTexts.has('토요일 아침은 알람 없이 일어나도 된다는 게 제일 좋죠.')).toBe(true);

    const idleTexts = new Set(DIALOGUE_BOOK.idle.map((e) => e.text));
    expect(idleTexts.has('방금 지운 거, 설마 필요한 거였나요? 난 몰라요.')).toBe(false);
    expect(idleTexts.has('헉, 방금 지우려던 거 중요한 파일 아니었나요?')).toBe(false);
    expect(idleTexts.has('방금 보낸 거, 아까 올렸던 거랑 똑같은 거 아닌가요?')).toBe(false);
  });

  it('formats KST midnight timestamps as 00:xx rather than 24:xx', () => {
    const midnightMs = new Date('2026-12-18T00:05:00+09:00').getTime();
    expect(formatDateTime(midnightMs)).toBe('2026-12-18 00:05');
    expect(formatDateTime(null)).toBe('');
  });
});
