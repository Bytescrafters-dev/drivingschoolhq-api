import { type ProgressBooking, theoryProgress } from './theory-progress.js';

let seq = 0;
const at = (day: number) => new Date(Date.UTC(2027, 2, day, 4));
function booking(
  day: number,
  attendanceStatus: ProgressBooking['attendanceStatus'],
  outcome: ProgressBooking['outcome'] = null,
  extra: Partial<ProgressBooking> = {},
  sessionStatus: ProgressBooking['session']['status'] = 'COMPLETED',
): ProgressBooking {
  seq += 1;
  return {
    id: `b-${String(seq).padStart(3, '0')}`,
    cycle: 1,
    attendanceStatus,
    outcome,
    outcomeRecordedAt: outcome ? at(day + 1) : null,
    outcomeRecordedByTenantUserId: outcome ? 'trainer' : null,
    session: {
      id: `s-${seq}`,
      status: sessionStatus,
      scheduledStartAt: at(day),
      scheduledEndAt: new Date(at(day).getTime() + 7_200_000),
    },
    ...extra,
  };
}

describe('theory training progress', () => {
  it('is pending with nothing booked, or everything cancelled', () => {
    expect(theoryProgress([], 1)).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
    });
    expect(
      theoryProgress([booking(1, 'CANCELLED', null, {}, 'CANCELLED')], 1),
    ).toMatchObject({ progressStatus: 'PENDING', counts: { cancelled: 1 } });
  });

  it('goes absent → more training → sufficient, completing only on SUFFICIENT', () => {
    const absent = booking(1, 'ABSENT');
    expect(theoryProgress([absent], 1)).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'NEEDS_RESCHEDULING',
      needsRescheduling: true,
    });
    const attended = booking(3, 'ATTENDED');
    expect(theoryProgress([absent, attended], 1)).toMatchObject({
      summaryCode: 'AWAITING_FEEDBACK',
      needsRescheduling: false,
    });
    const more = {
      ...attended,
      outcome: 'MORE_TRAINING_REQUIRED' as const,
      outcomeRecordedAt: at(4),
      outcomeRecordedByTenantUserId: 't',
    };
    expect(theoryProgress([absent, more], 1)).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'FURTHER_TRAINING_REQUIRED',
      needsFurtherTraining: true,
      currentCycleOutcome: 'MORE_TRAINING_REQUIRED',
    });
    const sufficient = booking(6, 'ATTENDED', 'SUFFICIENT');
    expect(theoryProgress([absent, more, sufficient], 1)).toMatchObject({
      progressStatus: 'COMPLETED',
      summaryCode: 'COMPLETED',
      completion: { bookingId: sufficient.id },
      counts: { enrolled: 3, attended: 2, absent: 1, pendingFeedback: 0 },
    });
  });

  it('shows an upcoming booking as scheduled', () => {
    const upcoming = booking(9, 'PENDING', null, {}, 'SCHEDULED');
    expect(theoryProgress([booking(1, 'ABSENT'), upcoming], 1)).toMatchObject({
      summaryCode: 'SCHEDULED',
      needsRescheduling: false,
      nextBooking: { id: upcoming.id },
      counts: { upcoming: 1 },
    });
  });

  it('never lets a later outcome in the same cycle undo completion', () => {
    const done = booking(1, 'ATTENDED', 'SUFFICIENT');
    const later = booking(3, 'ATTENDED', 'MORE_TRAINING_REQUIRED');
    expect(theoryProgress([done, later], 1)).toMatchObject({
      progressStatus: 'COMPLETED',
      completion: { bookingId: done.id },
    });
  });

  it('starts a reopened cycle from scratch: earlier outcomes never complete it', () => {
    const old = booking(1, 'ATTENDED', 'SUFFICIENT');
    expect(theoryProgress([old], 2)).toMatchObject({
      currentCycle: 2,
      progressStatus: 'PENDING',
      completion: null,
      currentCycleOutcome: null,
    });
    const fresh = booking(5, 'ATTENDED', 'SUFFICIENT', { cycle: 2 });
    expect(theoryProgress([old, fresh], 2).completion?.bookingId).toBe(
      fresh.id,
    );
  });
});
