import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsISO31661Alpha2,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { normalizeEmail } from '../../common/text/email.js';
import { normalizeContactPhone } from '../../common/text/phone.js';
import { ISO_DATE_PATTERN } from '../../common/time/calendar-date.js';
import { Trim } from '../../common/validation/validation-pipe.js';
import {
  BloodGroup,
  CustomerStatus,
  District,
  DrivingConditionType,
  Gender,
  PreferredLanguage,
} from '../../generated/prisma/enums.js';
import type { CustomerSort } from '../interfaces/customer.repository.js';

/** Sri Lankan forms → +94…, foreign numbers in international form. */
const IsContactPhone = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string'
        ? (normalizeContactPhone(value) ?? value)
        : value,
    ),
    IsString(),
    // Valid input was normalized by the transform, so it normalizes to
    // itself; malformed +94 numbers (normalizer → null) are rejected here.
    ValidateBy({
      name: 'isContactPhone',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && normalizeContactPhone(value) === value,
        defaultMessage: () =>
          'phone must be a Sri Lankan number (e.g. 0771234567) or an international number starting with +',
      },
    }),
  );

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const lowerEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeEmail(value) : value;

/** In PATCH bodies: may be omitted, but not null. */
const NotNull = () => ValidateIf((_, value) => value !== undefined);

export class DrivingConditionDto {
  @IsEnum(DrivingConditionType)
  type!: DrivingConditionType;

  /** Short operational context only — never clinical detail. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class CreateCustomerDto {
  @Trim()
  @IsString()
  @Length(1, 100)
  lastName!: string;

  @Trim()
  @IsString()
  @Length(1, 150)
  otherNames!: string;

  @Trim()
  @IsString()
  @Length(1, 150)
  nameWithInitials!: string;

  /** Old (9 digits + V/X) or new (12 digits) NIC. NIC and/or passport. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  nicNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  passportNumber?: string;

  /** ISO 3166-1 alpha-2; required with a passport. */
  @IsOptional()
  @Transform(upper)
  @IsISO31661Alpha2()
  passportCountry?: string;

  /** "YYYY-MM-DD". */
  @Matches(ISO_DATE_PATTERN, { message: 'dateOfBirth must be YYYY-MM-DD' })
  dateOfBirth!: string;

  @IsEnum(Gender)
  gender!: Gender;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(250)
  heightCm?: number;

  @IsOptional()
  @IsEnum(BloodGroup)
  bloodGroup?: BloodGroup;

  @IsContactPhone()
  phone!: string;

  @IsOptional()
  @Transform(lowerEmail)
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @Trim()
  @IsString()
  @Length(1, 200)
  addressLine1!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 200)
  addressLine2?: string;

  @Trim()
  @IsString()
  @Length(1, 100)
  city!: string;

  @IsEnum(District)
  district!: District;

  @IsOptional()
  @Trim()
  @Matches(/^\d{5}$/, { message: 'postalCode must be 5 digits' })
  postalCode?: string;

  /** ISO 3166-1 alpha-2; defaults to LK (omit it — null is rejected). */
  @NotNull()
  @Transform(upper)
  @IsISO31661Alpha2()
  nationality?: string;

  @IsOptional()
  @IsEnum(PreferredLanguage)
  preferredLanguage?: PreferredLanguage;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => DrivingConditionDto)
  drivingConditions?: DrivingConditionDto[];
}

/** Omitted = unchanged; null clears an optional field. */
export class UpdateCustomerDto {
  @NotNull()
  @Trim()
  @IsString()
  @Length(1, 100)
  lastName?: string;

  @NotNull()
  @Trim()
  @IsString()
  @Length(1, 150)
  otherNames?: string;

  @NotNull()
  @Trim()
  @IsString()
  @Length(1, 150)
  nameWithInitials?: string;

  /** null removes the NIC (a passport must remain). */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  nicNumber?: string | null;

  /** null removes the passport and its country (a NIC must remain). */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  passportNumber?: string | null;

  @IsOptional()
  @Transform(upper)
  @IsISO31661Alpha2()
  passportCountry?: string | null;

  @NotNull()
  @Matches(ISO_DATE_PATTERN, { message: 'dateOfBirth must be YYYY-MM-DD' })
  dateOfBirth?: string;

  @NotNull()
  @IsEnum(Gender)
  gender?: Gender;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(250)
  heightCm?: number | null;

  @IsOptional()
  @IsEnum(BloodGroup)
  bloodGroup?: BloodGroup | null;

  @NotNull()
  @IsContactPhone()
  phone?: string;

  @IsOptional()
  @Transform(lowerEmail)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @NotNull()
  @Trim()
  @IsString()
  @Length(1, 200)
  addressLine1?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 200)
  addressLine2?: string | null;

  @NotNull()
  @Trim()
  @IsString()
  @Length(1, 100)
  city?: string;

  @NotNull()
  @IsEnum(District)
  district?: District;

  @IsOptional()
  @Trim()
  @Matches(/^\d{5}$/, { message: 'postalCode must be 5 digits' })
  postalCode?: string | null;

  @NotNull()
  @Transform(upper)
  @IsISO31661Alpha2()
  nationality?: string;

  @IsOptional()
  @IsEnum(PreferredLanguage)
  preferredLanguage?: PreferredLanguage | null;
}

export class ReplaceDrivingConditionsDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => DrivingConditionDto)
  conditions!: DrivingConditionDto[];
}

export class DeactivateCustomerDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class CustomerLookupQuery {
  /** A full NIC or passport number. */
  @Trim()
  @IsString()
  @Length(1, 30)
  identity!: string;

  @IsOptional()
  @Transform(upper)
  @IsISO31661Alpha2()
  passportCountry?: string;
}

export class ListCustomersQuery {
  /** BRANCH: registered at the working branch (X-Branch-Id); SCHOOL: all. */
  @IsOptional()
  @IsIn(['BRANCH', 'SCHOOL'])
  scope: 'BRANCH' | 'SCHOOL' = 'BRANCH';

  /** With scope=SCHOOL only: customers registered at this branch. */
  @IsOptional()
  @IsUUID()
  registeredBranchId?: string;

  @IsOptional()
  @IsIn([...Object.values(CustomerStatus), 'ALL'])
  status: CustomerStatus | 'ALL' = CustomerStatus.ACTIVE;

  /** Number, NIC/passport prefix, phone or name (min 2 characters). */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(['createdAt', 'name', 'customerNumber'])
  sort: CustomerSort = 'createdAt';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;
}

export class SetProfilePhotoDto {
  /** A CUSTOMER_PHOTO upload from POST /tenant/files/uploads. */
  @IsUUID()
  fileId!: string;
}
