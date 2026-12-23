import { drivingConditions, turnSeconds } from './driving-conditions.js';
import {
  overallPractical,
  practicalProgress,
  type ProgressBooking,
} from './practical-progress.js';
import { bookingBlocker, sessionLabel } from './session-state.js';

const t = (hour: number, minute = 0) =>
  new Date(Date.UTC(2027, 2, 8, hour, minute));

let n = 0;
function booking(over: Partial<ProgressBooking> = {}): ProgressBooking {
  n += 1;
  return {
    id: `b${n}`,
    cycle: 1,
    attendanceStatus: 'PENDING',
    outcome: null,
    feedback: null,
    outcomeRecordedAt: null,
    outcomeRecordedByTenantUserId: null,
    turns: [],
    session: {
      id: `s${n}`,
      status: 'SCHEDULED',
      scheduledStartAt: t(9),
      scheduledEndAt: t(11),
    },
    ...over,
  };
}
const drove = (from = t(9), to = t(9, 20)) => ({
  startedAt: from,
  endedAt: to,
  durationSeconds: (to.getTime() - from.getTime()) / 1000,
});
const finished = {
  id: 's',
  status: 'COMPLETED' as const,
  scheduledStartAt: t(9),
  scheduledEndAt: t(11),
};
const assessed = (
  outcome: 'SUFFICIENT' | 'MORE_TRAINING_REQUIRED',
  over: Partial<ProgressBooking> = {},
) =>
  booking({
    attendanceStatus: 'ATTENDED',
    session: finished,
    turns: [drove()],
    outcome,
    feedback: 'Fine',
    outcomeRecordedAt: t(10),
    outcomeRecordedByTenantUserId: 'u1',
    ...over,
  });

describe('practicalProgress', () => {
  it('never completes by attendance or driving time', () => {
    expect(practicalProgress([], 1)).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
    });
    expect(
      practicalProgress(
        [
          booking({
            attendanceStatus: 'ATTENDED',
            session: finished,
            turns: [drove()],
          }),
        ],
        1,
      ),
    ).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'AWAITING_FEEDBACK',
      current: { drivingSeconds: 1200, pendingFeedback: 1 },
    });
  });

  it('completes on SUFFICIENT and keeps it despite later outcomes', () => {
    const done = assessed('SUFFICIENT');
    const later = assessed('MORE_TRAINING_REQUIRED', {
      outcomeRecordedAt: t(12),
    });
    const p = practicalProgress([later, done], 1);
    expect(p.completion?.bookingId).toBe(done.id);
    expect(p.progressStatus).toBe('COMPLETED');
    expect(p.latestOutcome?.outcome).toBe('MORE_TRAINING_REQUIRED');
  });

  it('starts over in a new cycle, keeping lifetime totals', () => {
    const p = practicalProgress([assessed('SUFFICIENT')], 2);
    expect(p).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'REOPENED',
      completion: null,
      current: { drivingSeconds: 0 },
      lifetime: { drivingSeconds: 1200 },
    });
  });

  it('separates further training from rescheduling', () => {
    const more = assessed('MORE_TRAINING_REQUIRED');
    expect(practicalProgress([more], 1)).toMatchObject({
      needsFurtherTraining: true,
      needsRescheduling: false,
    });
    const missed = booking({
      attendanceStatus: 'ABSENT',
      session: { ...finished, scheduledStartAt: t(13), scheduledEndAt: t(14) },
    });
    expect(practicalProgress([more, missed], 1)).toMatchObject({
      needsFurtherTraining: false,
      needsRescheduling: true,
    });
    expect(practicalProgress([more, booking()], 1).summaryCode).toBe(
      'SCHEDULED',
    );
  });

  it('asks for feedback again after another turn', () => {
    const again = assessed('MORE_TRAINING_REQUIRED', {
      turns: [drove(), drove(t(10, 10), t(10, 30))],
    });
    expect(practicalProgress([again], 1).summaryCode).toBe('AWAITING_FEEDBACK');
  });
});

describe('overallPractical', () => {
  const c = (
    progressStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED',
    applicability: 'REQUIRED' | 'OPTIONAL' | 'EXEMPT' = 'REQUIRED',
    withdrawn = false,
  ) => ({ progressStatus, applicability, withdrawn }) as const;
  it('counts required and optional classes that are not withdrawn', () => {
    expect(overallPractical([])).toMatchObject({ status: 'NOT_REQUIRED' });
    expect(
      overallPractical([c('COMPLETED'), c('PENDING', 'REQUIRED', true)]),
    ).toEqual({ status: 'COMPLETED', completed: 1, total: 1 });
    expect(
      overallPractical([c('COMPLETED'), c('PENDING', 'OPTIONAL')]),
    ).toEqual({ status: 'IN_PROGRESS', completed: 1, total: 2 });
  });
});

describe('drivingConditions', () => {
  const evaluate = (
    restrictions: Parameters<typeof drivingConditions>[0]['restrictions'],
    transmission: 'AUTOMATIC' | 'MANUAL' | null,
  ) =>
    drivingConditions({
      conditions: [],
      restrictions,
      vehicle: { transmission },
    });
  it('needs a vehicle recorded automatic; an unknown one does not count', () => {
    expect(evaluate(['AUTOMATIC_TRANSMISSION_ONLY'], 'AUTOMATIC')).toEqual([]);
    for (const other of ['MANUAL', null] as const) {
      expect(evaluate(['AUTOMATIC_TRANSMISSION_ONLY'], other)).toEqual([
        'AUTOMATIC_VEHICLE_REQUIRED',
      ]);
    }
  });
  it('blocks what the school cannot confirm, and leaves lenses to the instructor', () => {
    expect(
      evaluate(
        ['ADAPTED_VEHICLE_REQUIRED', 'CORRECTIVE_LENSES_REQUIRED'],
        'MANUAL',
      ),
    ).toEqual(['ADAPTED_VEHICLE_REQUIRED']);
  });
  it('counts whole seconds', () => {
    expect(turnSeconds(t(9), new Date(t(9).getTime() + 1999))).toBe(1);
  });
});

describe('session state', () => {
  const session = {
    status: 'SCHEDULED' as const,
    scheduledStartAt: t(9),
    scheduledEndAt: t(11),
    vehicleId: 'v',
    revision: 3,
  };
  const accepted = { status: 'ACCEPTED' as const, sessionRevision: 3 };
  it('takes bookings only with the current details accepted, before the start', () => {
    expect(bookingBlocker(session, accepted, t(8))).toBeNull();
    expect(
      bookingBlocker(session, { ...accepted, sessionRevision: 2 }, t(8)),
    ).toBe('INSTRUCTOR_ACCEPTANCE_PENDING');
    expect(bookingBlocker(session, accepted, t(9))).toBe(
      'SESSION_START_PASSED',
    );
    expect(
      bookingBlocker({ ...session, vehicleId: null }, accepted, t(8)),
    ).toBe('VEHICLE_REQUIRED');
  });
  it('labels a session whose resources became unusable', () => {
    expect(sessionLabel(session, accepted, null, t(8))).toBe(
      'OPEN_FOR_ENROLMENT',
    );
    expect(sessionLabel(session, accepted, 'VEHICLE_X', t(8))).toBe(
      'NEEDS_REVIEW',
    );
  });
});
