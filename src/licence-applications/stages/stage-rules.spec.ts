import {
  effectiveApplicability,
  plannedStages,
  theoryFollowing,
} from './stage-rules.js';

const requirement = (
  stageType: string,
  scope: 'APPLICATION' | 'VEHICLE_CLASS',
  applicability: string,
) =>
  ({
    id: `req-${stageType}`,
    stageType,
    scope,
    applicability,
    label: stageType,
    kind: 'OFFICIAL',
    instructions: null,
    sortOrder: 1,
  }) as never;

describe('stage rules', () => {
  it('plans shared stages once and class stages per requested class', () => {
    const stages = plannedStages(
      {
        stageRequirements: [
          requirement('WRITTEN_TEST', 'APPLICATION', 'REQUIRED'),
          requirement('PRACTICAL_TEST', 'VEHICLE_CLASS', 'REQUIRED'),
        ],
      },
      ['avc-a', 'avc-b'],
    );
    expect(stages).toEqual([
      expect.objectContaining({
        stageType: 'WRITTEN_TEST',
        applicationVehicleClassId: null,
      }),
      expect.objectContaining({
        stageType: 'PRACTICAL_TEST',
        applicationVehicleClassId: 'avc-a',
      }),
      expect.objectContaining({
        stageType: 'PRACTICAL_TEST',
        applicationVehicleClassId: 'avc-b',
      }),
    ]);
  });

  it('never treats an undetermined conditional stage as exempt', () => {
    expect(
      effectiveApplicability({
        configuredApplicability: 'CONDITIONAL',
        resolvedApplicability: null,
      }),
    ).toBe('CONDITIONAL');
    expect(
      effectiveApplicability({
        configuredApplicability: 'CONDITIONAL',
        resolvedApplicability: 'EXEMPT',
      }),
    ).toBe('EXEMPT');
  });

  it('offers theory training when the written test is required', () => {
    expect(theoryFollowing('REQUIRED')).toBe('OPTIONAL');
    expect(theoryFollowing('EXEMPT')).toBe('EXEMPT');
  });
});
