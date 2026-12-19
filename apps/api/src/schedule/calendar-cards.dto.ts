import { Allow } from 'class-validator';

/** 0567 calendar card commands. Every field is closed-validated by the shared contract validators in the service. */
export class CreateCalendarCardDto {
  @Allow() kind?: unknown; @Allow() programId?: unknown; @Allow() name?: unknown; @Allow() roomName?: unknown; @Allow() capacity?: unknown;
  @Allow() bookingPolicy?: unknown; @Allow() instructorPrincipalId?: unknown; @Allow() localDate?: unknown; @Allow() localStartTime?: unknown;
  @Allow() durationMinutes?: unknown; @Allow() repeatWeekdays?: unknown; @Allow() repeatUntil?: unknown;
}
export class MoveCalendarCardDto { @Allow() expectedVersion?: unknown; @Allow() startsAt?: unknown; @Allow() endsAt?: unknown }
/** 0796 "this and all future": the class's and its roster's versions and the dragged class's new times. */
export class MoveCalendarRosterDto { @Allow() expectedVersion?: unknown; @Allow() expectedRosterVersion?: unknown; @Allow() startsAt?: unknown; @Allow() endsAt?: unknown }
