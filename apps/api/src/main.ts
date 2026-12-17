import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { generalJsonTransport } from './foundation/general-json-transport.js';
import { publicFormTransport } from './marketing/public-form-transport.js';
import { publicReferralTransport } from './referrals/public-referral-transport.js';
import { publicSiteTransport } from './website/public-site-transport.js';
import { publicSiteChatTransport } from './website/public-site-chat.js';
import { publicEventTransport } from './schedule/public-event-transport.js';
import { publicBookingTypeTransport } from './schedule/public-booking-type-transport.js';
import { publicShareCalendarTransport } from './schedule/public-share-calendar-transport.js';
import { walkInKioskTransport } from './walk-in-kiosk/walk-in-kiosk-transport.js';
import { publicCheckoutTransport } from './school-checkout/public-school-checkout.js';
import { publicAgreementLinkTransport } from './membership-agreement/public-agreement-link-transport.js';
import { publicCardLinkTransport } from './school-payments/public-card-link-transport.js';
import { kioskTransport } from './kiosk/kiosk-transport.js';
import { publicMediaTransport, schoolMediaUploadTransport } from './school-media/school-media-transport.js';
import { publicDesignTvTransport } from './creative-studio/design-tv-transport.js';
import { canvaSendTransport } from './creative-studio/canva/canva.controller.js';
import { paymentWebhookTransport } from './payments/payment-webhook-transport.js';
import { schoolPayWebhookTransport } from './school-payments/school-pay-webhook.js';
import { shopifyWebhookTransport } from './commerce/shopify/shopify-webhook.js';
import { communicationWebhookTransport } from './communication/delivery/communication-webhook.controller.js';
import { assistantTransport } from './assistants/assistant-transport.js';
import { RuntimeDatabaseService } from './foundation/runtime-database.service.js';
import { validateDeploymentConfiguration } from './foundation/production-config.js';
import { emitTelemetry, HonTelemetryLogger } from './observability/telemetry.js';
import { diagnosticIdMiddleware, HonExceptionFilter, installProcessTelemetry, transportErrorHandler } from './observability/http-telemetry.js';

async function bootstrap(): Promise<void> {
  installProcessTelemetry();
  // Refuse to start rather than run a production build with development or unverified settings.
  const configuration = validateDeploymentConfiguration();
  if (configuration.failures.length) {
    emitTelemetry('fatal', 'startup.configuration_refused', { component: 'bootstrap', context: configuration.deployment, message: configuration.failures.join(',') });
    process.exit(1);
  }
  const app = await NestFactory.create(AppModule, { cors: false, bodyParser: false, logger: new HonTelemetryLogger() });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use(diagnosticIdMiddleware());
  // JSON escaping may expand 256 KiB CSV; domain validation retains strict caps.
  app.use(kioskTransport());
  app.use(publicFormTransport());
  app.use(publicReferralTransport());
  app.use(publicSiteTransport());
  app.use(publicSiteChatTransport());
  app.use(publicEventTransport());
  app.use(publicBookingTypeTransport());
  app.use(publicShareCalendarTransport());
  app.use(walkInKioskTransport());
  app.use(publicAgreementLinkTransport());
  app.use(publicCardLinkTransport());
  app.use(publicCheckoutTransport());
  app.use(publicMediaTransport());
  app.use(publicDesignTvTransport());
  app.use(schoolMediaUploadTransport());
  app.use(canvaSendTransport());
  app.use(paymentWebhookTransport());
  app.use(schoolPayWebhookTransport());
  app.use(shopifyWebhookTransport());
  app.use(communicationWebhookTransport());
  // 0768 outside AI assistants: HON's connector and its OAuth endpoints (404 until HON_ASSISTANT_CONNECT_APPROVED=true).
  app.use(assistantTransport(app.get(RuntimeDatabaseService)));
  app.use(generalJsonTransport());
  app.use(transportErrorHandler());
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  // SIGTERM during a deploy closes the runtime pool (RuntimeDatabaseService.onModuleDestroy).
  app.enableShutdownHooks();

  const port = Number(process.env.HON_API_PORT ?? 3001);
  await app.listen(port, '0.0.0.0');
  emitTelemetry('info', 'startup.listening', { component: 'bootstrap', context: configuration.deployment });
}

void bootstrap();
