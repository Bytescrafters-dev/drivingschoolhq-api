import { expectAppError } from '../../../../test/support/fakes.js';
import {
  checkCapacity,
  isOverdue,
  overlaps,
  validateSchedule,
} from './session-rules.js';

const t = (hhmm: string) => new Date(`2027-01-09T${hhmm}:00.000Z`);
const p = (a: string, b: string) => ({ startsAt: t(a), endsAt: t(b) });

describe('theory session rules', () => {
  it('treats periods as half-open: adjacent sessions do not overlap', () => {
    expect(overlaps(p('09:00', '11:00'), p('11:00', '12:00'))).toBe(false);
    expect(overlaps(p('09:00', '11:00'), p('10:59', '12:00'))).toBe(true);
    expect(overlaps(p('09:00', '11:00'), p('09:30', '10:00'))).toBe(true);
    expect(overlaps(p('09:00', '11:00'), p('08:00', '09:00'))).toBe(false);
  });

  it('allows going over capacity only with an acknowledgement', async () => {
    expect(checkCapacity(20, 19, 1, false)).toMatchObject({ exceeded: false });
    expect(checkCapacity(null, 500, 1, false).exceeded).toBe(false);
    const error = await expectAppError(
      Promise.resolve().then(() => checkCapacity(20, 20, 1, false)),
      'SESSION_CAPACITY_EXCEEDED',
    );
    expect(error.details).toEqual({
      capacity: 20,
      currentParticipants: 20,
      resultingParticipants: 21,
      acknowledgementRequired: true,
    });
    expect(checkCapacity(20, 18, 3, true)).toMatchObject({
      exceeded: true,
      resultingParticipants: 21,
    });
  });

  it('flags scheduled sessions whose time has passed as overdue', () => {
    const s = { status: 'SCHEDULED' as const, scheduledEndAt: t('11:00') };
    expect(isOverdue(s, t('10:59'))).toBe(false);
    expect(isOverdue(s, t('11:00'))).toBe(true);
    expect(isOverdue({ ...s, status: 'IN_PROGRESS' }, t('12:00'))).toBe(false);
  });

  it('requires a future start and an end after the start', async () => {
    await expectAppError(
      Promise.resolve().then(() =>
        validateSchedule(p('10:00', '10:00'), t('08:00')),
      ),
      'SESSION_TIMES_INVALID',
    );
    await expectAppError(
      Promise.resolve().then(() =>
        validateSchedule(p('10:00', '11:00'), t('10:00')),
      ),
      'SESSION_START_IN_PAST',
    );
  });
});
