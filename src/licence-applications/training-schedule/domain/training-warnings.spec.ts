import { AppError } from '../../../common/errors/app-error.js';
import {
  assertAcknowledged,
  type TrainingWarning,
  warningsFingerprint,
} from './training-warnings.js';

const warning = (facts: unknown): TrainingWarning => ({
  code: 'SESSION_CAPACITY_EXCEEDED',
  message: 'Full',
  details: { capacity: 1 },
  facts,
});

const codeOf = (work: () => void) => {
  try {
    work();
  } catch (error) {
    return (error as AppError).code;
  }
  return null;
};

describe('assertAcknowledged', () => {
  const warnings = [warning({ enrolled: 1 })];
  const fingerprint = warningsFingerprint('ENROL', ['s1', 'a1'], warnings);
  const answer = { warnings: ['SESSION_CAPACITY_EXCEEDED'], fingerprint };

  it('passes without warnings and with a matching answer', () => {
    expect(
      codeOf(() => assertAcknowledged('ENROL', ['s1'], [], null)),
    ).toBeNull();
    expect(
      codeOf(() => assertAcknowledged('ENROL', ['s1', 'a1'], warnings, answer)),
    ).toBeNull();
  });

  it('refuses no answer, changed facts, another target or a missing code', () => {
    expect(
      codeOf(() => assertAcknowledged('ENROL', ['s1', 'a1'], warnings, null)),
    ).toBe('TRAINING_ACKNOWLEDGEMENT_REQUIRED');
    for (const attempt of [
      () =>
        assertAcknowledged(
          'ENROL',
          ['s1', 'a1'],
          [warning({ enrolled: 2 })],
          answer,
        ),
      () => assertAcknowledged('ENROL', ['s1', 'a2'], warnings, answer),
      () =>
        assertAcknowledged('ENROL', ['s1', 'a1'], warnings, {
          warnings: [],
          fingerprint,
        }),
    ]) {
      expect(codeOf(attempt)).toBe('TRAINING_WARNINGS_CHANGED');
    }
  });
});
