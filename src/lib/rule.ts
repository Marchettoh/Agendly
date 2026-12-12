import { describeRule as describe, type RecurrenceRule } from '../../functions/src/shared/recurrence';

type WithRule = Pick<RecurrenceRule, 'recurrence' | 'repeatEvery' | 'repeatDays' | 'repeatUntil' | 'skipDates'> & { recurrence: RecurrenceRule['recurrence'] };

/** Regola di ricorrenza di un impegno (o di un modulo), con le eventuali date saltate. */
export const ruleOf = (x: Partial<WithRule> & { recurrence: RecurrenceRule['recurrence'] }): RecurrenceRule => ({
  recurrence: x.recurrence,
  repeatEvery: x.repeatEvery ?? 1,
  repeatDays: x.repeatDays ?? null,
  repeatUntil: x.repeatUntil ?? null,
  skipDates: x.skipDates ?? [],
});

export const describeRule = (x: Partial<WithRule> & { recurrence: RecurrenceRule['recurrence'] }, anchor: string) => describe(ruleOf(x), anchor);
