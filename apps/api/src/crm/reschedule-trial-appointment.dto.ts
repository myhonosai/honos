import type { RescheduleTrialAppointmentInput } from '@hon/contracts';
import { IsISO8601, IsInt, Min } from 'class-validator';

/**
 * Tenant, appointment, type, status, actor and source are server-derived. A move accepts only the new times and the
 * version the caller saw; location and notes stay as they were.
 */
export class RescheduleTrialAppointmentDto implements RescheduleTrialAppointmentInput {
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsISO8601({ strict: true })
  endsAt!: string;

  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
