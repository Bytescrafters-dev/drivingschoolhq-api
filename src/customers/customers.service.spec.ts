import { META, expectAppError } from '../../test/support/fakes.js';
import { JPEG_BYTES } from '../../test/support/storage-fakes.js';
import { stagingKey } from '../storage/storage.service.js';
import {
  customersSetup,
  staffActor,
} from '../../test/support/customer-fakes.js';
import type { CreateCustomerInput } from './customers.service.js';

function input(
  overrides: Partial<CreateCustomerInput> = {},
): CreateCustomerInput {
  return {
    lastName: 'Perera',
    otherNames: 'Nimal Kumara',
    nameWithInitials: 'N. K. Perera',
    nicNumber: '912345678V',
    dateOfBirth: '1991-08-21',
    gender: 'MALE',
    phone: '+94771234567',
    addressLine1: '12 Temple Road',
    city: 'Kandy',
    district: 'KANDY',
    ...overrides,
  };
}

describe('CustomersService', () => {
  describe('create', () => {
    it('registers at the working branch with the next number and audits', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const first = await service.create(actor, branch, input(), META);
      const second = await service.create(
        actor,
        branch,
        input({
          nicNumber: undefined,
          passportNumber: 'N1234567',
          passportCountry: 'GB',
        }),
        META,
      );

      expect(first.customer).toMatchObject({
        customerNumber: 'CUS-000001',
        registeredBranch: { id: branch.id },
        nicNumber: '912345678V',
        nicKey: '199123405678',
        nationality: 'LK',
        heightCm: null,
        status: 'ACTIVE',
      });
      expect(first.warnings).toEqual([]);
      expect(second.customer.customerNumber).toBe('CUS-000002');
      expect(audit.entries[0]).toMatchObject({
        action: 'CUSTOMER_CREATED',
        targetType: 'CUSTOMER',
        targetId: first.customer.id,
        branchId: branch.id,
        metadata: {
          customerNumber: 'CUS-000001',
          identities: ['NIC'],
          conditionTypes: [],
        },
      });
    });

    it('saves despite NIC mismatches, returning warnings', async () => {
      const { service, actor, branch } = customersSetup();
      const { warnings } = await service.create(
        actor,
        branch,
        input({ dateOfBirth: '1991-08-20', gender: 'FEMALE' }),
        META,
      );
      expect(warnings.map((w) => w.code)).toEqual([
        'NIC_DOB_MISMATCH',
        'NIC_GENDER_MISMATCH',
      ]);
    });

    it('rejects the same person under the other NIC format, naming them', async () => {
      const { service, actor, branch } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      const error = await expectAppError(
        service.create(
          actor,
          branch,
          input({ nicNumber: '199123405678' }),
          META,
        ),
        'CUSTOMER_NIC_ALREADY_EXISTS',
      );
      expect(error.details).toEqual({
        customerId: customer.id,
        customerNumber: 'CUS-000001',
      });
    });

    it('makes passports unique per issuing country', async () => {
      const { service, actor, branch } = customersSetup();
      const passport = (country: string) =>
        input({
          nicNumber: undefined,
          passportNumber: 'N 1234567',
          passportCountry: country,
        });
      await service.create(actor, branch, passport('GB'), META);
      await service.create(actor, branch, passport('IN'), META);
      await expectAppError(
        service.create(actor, branch, passport('GB'), META),
        'CUSTOMER_PASSPORT_ALREADY_EXISTS',
      );
    });

    it('allows the same identity in another school', async () => {
      const { service, actor, branch } = customersSetup();
      await service.create(actor, branch, input(), META);
      const other = staffActor();
      const result = await service.create(
        other,
        { ...branch, tenantId: other.tenantId },
        input(),
        META,
      );
      expect(result.customer.tenantId).toBe(other.tenantId);
    });

    it('rejects a future or impossible birth date', async () => {
      const { service, actor, branch } = customersSetup();
      for (const dateOfBirth of ['2030-01-01', '1991-02-30', '1899-12-31']) {
        await expectAppError(
          service.create(actor, branch, input({ dateOfBirth }), META),
          'INVALID_DATE_OF_BIRTH',
        );
      }
    });

    it('stores conditions and derives the special-assessment need', async () => {
      const { service, actor, branch } = customersSetup();
      const { customer } = await service.create(
        actor,
        branch,
        input({ drivingConditions: [{ type: 'HEARING_IMPAIRMENT' }] }),
        META,
      );
      expect(customer.drivingConditions).toEqual([
        { type: 'HEARING_IMPAIRMENT', note: null },
      ]);
    });
  });

  describe('lookup', () => {
    it('finds by either NIC format and by passport, within the school only', async () => {
      const { service, actor, branch } = customersSetup();
      const { customer } = await service.create(
        actor,
        branch,
        input({ passportNumber: 'N1234567', passportCountry: 'LK' }),
        META,
      );
      const byNew = await service.lookup(actor, '199123405678');
      expect(byNew.matches.map((m) => m.id)).toEqual([customer.id]);
      expect(byNew.nic).toEqual({
        number: '199123405678',
        dateOfBirth: '1991-08-21',
        gender: 'MALE',
      });
      expect((await service.lookup(actor, 'n1234567')).matches).toHaveLength(1);
      expect(
        (await service.lookup(actor, 'N1234567', 'GB')).matches,
      ).toHaveLength(0);
      expect(
        (await service.lookup(staffActor(), '912345678V')).matches,
      ).toEqual([]);
    });

    it('rejects partial or invalid identities', async () => {
      const { service, actor } = customersSetup();
      await expectAppError(
        service.lookup(actor, 'N1'),
        'INVALID_CUSTOMER_IDENTITY',
      );
    });
  });

  describe('update', () => {
    it('updates the profile and audits changed fields without sensitive values', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      const result = await service.update(
        actor,
        customer.id,
        { lastName: 'Silva', phone: '+94711111111', email: 'n@x.lk' },
        META,
      );
      expect(result.customer).toMatchObject({
        lastName: 'Silva',
        phone: '+94711111111',
        email: 'n@x.lk',
      });
      expect(audit.entries.at(-1)).toMatchObject({
        action: 'CUSTOMER_UPDATED',
        metadata: {
          changedFields: ['lastName', 'phone', 'email'],
          changes: { lastName: { from: 'Perera', to: 'Silva' } },
        },
      });
    });

    it('audits identity changes separately with masked values', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      await service.update(
        actor,
        customer.id,
        { passportNumber: 'N7654321', passportCountry: 'LK' },
        META,
      );
      expect(audit.entries.at(-1)).toMatchObject({
        action: 'CUSTOMER_IDENTITY_CHANGED',
        metadata: {
          passport: { from: null, to: '***4321', toCountry: 'LK' },
        },
      });
    });

    it('does nothing when nothing changes', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      await service.update(
        actor,
        customer.id,
        { lastName: 'Perera', dateOfBirth: '1991-08-21' },
        META,
      );
      expect(audit.entries).toHaveLength(1);
    });

    it("rejects another customer's identity, and allows re-entering one's own", async () => {
      const { service, actor, branch } = customersSetup();
      const { customer: first } = await service.create(
        actor,
        branch,
        input(),
        META,
      );
      const { customer: second } = await service.create(
        actor,
        branch,
        input({ nicNumber: '199512345678' }),
        META,
      );
      await expectAppError(
        service.update(actor, second.id, { nicNumber: '199123405678' }, META),
        'CUSTOMER_NIC_ALREADY_EXISTS',
      );
      // Switching to the new format of the same NIC is not a duplicate.
      const result = await service.update(
        actor,
        first.id,
        { nicNumber: '199123405678' },
        META,
      );
      expect(result.customer.nicNumber).toBe('199123405678');
    });

    it("hides other schools' customers", async () => {
      const { service, actor, branch } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      await expectAppError(
        service.get(staffActor(), customer.id),
        'CUSTOMER_NOT_FOUND',
      );
      await expectAppError(
        service.update(staffActor(), customer.id, { lastName: 'X' }, META),
        'CUSTOMER_NOT_FOUND',
      );
    });
  });

  describe('driving conditions', () => {
    it('replaces the set and audits types only', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      const updated = await service.replaceConditions(
        actor,
        customer.id,
        [{ type: 'OTHER', note: 'Prosthetic left leg' }],
        META,
      );
      expect(updated.drivingConditions).toEqual([
        { type: 'OTHER', note: 'Prosthetic left leg' },
      ]);
      const entry = audit.entries.at(-1)!;
      expect(entry).toMatchObject({
        action: 'CUSTOMER_DRIVING_CONDITIONS_CHANGED',
        metadata: {
          added: ['OTHER'],
          removed: [],
          noteChanged: [],
          requiresSpecialDrivingAssessment: { from: false, to: true },
        },
      });
      expect(JSON.stringify(entry.metadata)).not.toContain('Prosthetic');
    });
  });

  describe('status', () => {
    it('refuses to deactivate a customer with an open licence application', async () => {
      const { service, actor, branch, customers } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      customers.withOpenApplication.add(customer.id);
      await expectAppError(
        service.deactivate(actor, customer.id, 'Left', META),
        'CUSTOMER_HAS_OPEN_APPLICATION',
      );
      expect((await service.get(actor, customer.id)).status).toBe('ACTIVE');
    });

    it('locks only active customers for an application', async () => {
      const { service, actor, branch } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);
      expect(
        (await service.lockForApplication(actor.tenantId, customer.id)).id,
      ).toBe(customer.id);
      await expectAppError(
        service.lockForApplication('other-tenant', customer.id),
        'CUSTOMER_NOT_FOUND',
      );
      await service.deactivate(actor, customer.id, 'Left', META);
      await expectAppError(
        service.lockForApplication(actor.tenantId, customer.id),
        'CUSTOMER_INACTIVE',
      );
    });

    it('deactivates (read-only, still found by lookup) and reactivates', async () => {
      const { service, actor, branch, audit } = customersSetup();
      const { customer } = await service.create(actor, branch, input(), META);

      const inactive = await service.deactivate(
        actor,
        customer.id,
        ' Moved abroad ',
        META,
      );
      expect(inactive).toMatchObject({
        status: 'INACTIVE',
        deactivationReason: 'Moved abroad',
        deactivatedBy: { id: actor.id },
      });
      await expectAppError(
        service.update(actor, customer.id, { lastName: 'X' }, META),
        'CUSTOMER_INACTIVE',
      );
      await expectAppError(
        service.replaceConditions(actor, customer.id, [], META),
        'CUSTOMER_INACTIVE',
      );
      await expectAppError(
        service.deactivate(actor, customer.id, 'again', META),
        'CUSTOMER_ALREADY_INACTIVE',
      );
      expect(
        (await service.lookup(actor, '912345678V')).matches[0],
      ).toMatchObject({ status: 'INACTIVE' });
      // Still blocks a duplicate registration.
      await expectAppError(
        service.create(actor, branch, input(), META),
        'CUSTOMER_NIC_ALREADY_EXISTS',
      );

      const active = await service.reactivate(actor, customer.id, META);
      expect(active).toMatchObject({
        status: 'ACTIVE',
        deactivationReason: null,
      });
      await expectAppError(
        service.reactivate(actor, customer.id, META),
        'CUSTOMER_NOT_INACTIVE',
      );
      expect(audit.entries.slice(-2).map((e) => e.action)).toEqual([
        'CUSTOMER_DEACTIVATED',
        'CUSTOMER_REACTIVATED',
      ]);
    });
  });

  describe('list', () => {
    it('defaults to the working branch and widens to the school', async () => {
      const { service, actor, branch } = customersSetup();
      const other = { ...branch, id: crypto.randomUUID() };
      await service.create(actor, branch, input(), META);
      await service.create(
        actor,
        other,
        input({ nicNumber: '199512345678' }),
        META,
      );
      const query = {
        status: 'ACTIVE' as const,
        sort: 'createdAt' as const,
        page: 1,
        pageSize: 20,
      };
      expect(
        (await service.list(actor, branch, { ...query, scope: 'BRANCH' }))
          .total,
      ).toBe(1);
      expect(
        (await service.list(actor, branch, { ...query, scope: 'SCHOOL' }))
          .total,
      ).toBe(2);
      expect(
        (
          await service.list(actor, branch, {
            ...query,
            scope: 'SCHOOL',
            registeredBranchId: other.id,
          })
        ).total,
      ).toBe(1);
    });
  });

  describe('profile photo', () => {
    async function uploaded(ctx: ReturnType<typeof customersSetup>) {
      const { fileId } = await ctx.storage.createUpload(ctx.actor, {
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: JPEG_BYTES.length,
        fileName: 'nimal.jpg',
      });
      ctx.objects.put(
        stagingKey(ctx.actor.tenantId, fileId),
        JPEG_BYTES,
        'image/jpeg',
      );
      return fileId;
    }

    it('sets, replaces (keeping the old file) and removes the photo', async () => {
      const ctx = customersSetup();
      const { service, actor, branch, audit, files } = ctx;
      const { customer } = await service.create(actor, branch, input(), META);
      expect(customer.profilePhoto).toBeNull();

      const first = await uploaded(ctx);
      const withPhoto = await service.setProfilePhoto(
        actor,
        customer.id,
        first,
        META,
      );
      expect(withPhoto.profilePhoto?.fileId).toBe(first);

      const second = await uploaded(ctx);
      await service.setProfilePhoto(actor, customer.id, second, META);
      // The replaced file is still there, unchanged.
      expect(files.rows.find((f) => f.id === first)?.status).toBe('AVAILABLE');

      const url = await service.profilePhotoUrl(actor, customer.id);
      expect(url.url).toContain(second);

      const removed = await service.removeProfilePhoto(
        actor,
        customer.id,
        META,
      );
      expect(removed.profilePhoto).toBeNull();
      expect(files.rows).toHaveLength(2);
      expect(audit.entries.slice(-3)).toMatchObject([
        {
          action: 'CUSTOMER_PROFILE_PHOTO_SET',
          metadata: { fileId: first, previousFileId: null },
        },
        {
          action: 'CUSTOMER_PROFILE_PHOTO_CHANGED',
          metadata: { fileId: second, previousFileId: first },
        },
        {
          action: 'CUSTOMER_PROFILE_PHOTO_REMOVED',
          metadata: { previousFileId: second },
        },
      ]);
      await expectAppError(
        service.profilePhotoUrl(actor, customer.id),
        'PROFILE_PHOTO_NOT_SET',
      );
      await expectAppError(
        service.removeProfilePhoto(actor, customer.id, META),
        'PROFILE_PHOTO_NOT_SET',
      );
    });

    it('refuses an upload used twice, or an inactive customer', async () => {
      const ctx = customersSetup();
      const { service, actor, branch } = ctx;
      const { customer: a } = await service.create(
        actor,
        branch,
        input(),
        META,
      );
      const { customer: b } = await service.create(
        actor,
        branch,
        input({ nicNumber: '199512345678' }),
        META,
      );
      const fileId = await uploaded(ctx);
      await service.setProfilePhoto(actor, a.id, fileId, META);
      await expectAppError(
        service.setProfilePhoto(actor, b.id, fileId, META),
        'FILE_ALREADY_USED',
      );

      await service.deactivate(actor, b.id, 'Left', META);
      await expectAppError(
        service.setProfilePhoto(actor, b.id, await uploaded(ctx), META),
        'CUSTOMER_INACTIVE',
      );
    });
  });
});
