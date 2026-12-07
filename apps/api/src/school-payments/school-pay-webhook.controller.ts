import { Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { SchoolPayWebhookService } from './school-pay-webhook.service.js';

/**
 * B-TUI-2 piece 5b (0758): Stripe Connect events for the schools' own accounts (test mode). No HON identity: authenticity
 * is the provider signature over the raw body, which schoolPayWebhookTransport keeps as a Buffer. A non-2xx answer makes
 * Stripe deliver the event again.
 */
@Controller('school-pay-webhooks')
export class SchoolPayWebhookController {
  constructor(private readonly webhooks: SchoolPayWebhookService) {}
  @Post('stripe') @HttpCode(200)
  async stripe(@Req() req: Request, @Headers('stripe-signature') signature: string | undefined) {
    const receipt = await this.webhooks.handleStripe(req.body, signature);
    return { received: true, outcome: receipt.event.outcome, replayed: receipt.replayed };
  }
}
