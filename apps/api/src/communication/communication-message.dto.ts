import {
  COMMUNICATION_MESSAGE_CHANNELS,
  type CreateCommunicationMessageInput,
  type QueueCommunicationMessageInput,
  type RescheduleCommunicationMessageInput,
  type CancelCommunicationMessageInput,
} from '@hon/contracts';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/** The client may supply only recipient, channel, content, an optional schedule and, for an email, an optional subject. */
export class CreateCommunicationMessageDto implements CreateCommunicationMessageInput {
  @IsUUID()
  recipientPersonId!: string;

  @IsIn([...COMMUNICATION_MESSAGE_CHANNELS])
  channel!: (typeof COMMUNICATION_MESSAGE_CHANNELS)[number];

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;

  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  scheduledAt?: string;

  /** EMAIL only; the service checks the channel, trimming and control characters. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  emailSubject?: string;
}

/** Queueing requires an optimistic-concurrency version supplied by the human UI. */
export class QueueCommunicationMessageDto implements QueueCommunicationMessageInput {
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

/** Send later: move a waiting scheduled message to another time (the service checks the window). */
export class RescheduleCommunicationMessageDto implements RescheduleCommunicationMessageInput {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsISO8601({ strict: true, strictSeparator: true })
  scheduledAt!: string;
}

/** Send later: cancel a waiting scheduled message. */
export class CancelCommunicationMessageDto implements CancelCommunicationMessageInput {
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class ListCommunicationMessagesDto {
  @IsOptional()
  @IsUUID()
  recipientPersonId?: string;

  @IsOptional()
  @IsIn([...COMMUNICATION_MESSAGE_CHANNELS])
  channel?: (typeof COMMUNICATION_MESSAGE_CHANNELS)[number];

  @IsOptional()
  @IsIn(['DRAFT', 'QUEUED', 'CANCELLED'])
  lifecycle?: 'DRAFT' | 'QUEUED' | 'CANCELLED';

  /** Send later: WAITING lists only queued messages whose time is still ahead and that have not started sending, soonest first. */
  @IsOptional()
  @IsIn(['WAITING'])
  scheduled?: 'WAITING';

  @IsOptional()
  @IsInt()
  @Min(1)
  limit?: number;
}

/** 0792: first opens of up to 50 of this school's emails, ids comma-separated. */
export class ListCommunicationMessageOpensDto {
  @IsString()
  @MinLength(36)
  @MaxLength(50 * 37)
  messageIds!: string;
}
