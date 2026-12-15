import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { getCorsOrigins } from './common/cors';
import { SecureIoAdapter } from './common/secure-io.adapter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const origins = getCorsOrigins(config);

  // The API only ever returns JSON, so the CSP forbids loading or framing anything.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use(cookieParser());

  app.setGlobalPrefix('api');
  // Explicit allow-list: cookies are sent with credentials, so never reflect arbitrary origins.
  app.enableCors({ origin: origins, credentials: true });
  app.useWebSocketAdapter(new SecureIoAdapter(app, origins));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = config.get<number>('PORT', 4010);
  await app.listen(port);
  Logger.log(`Orderwise API listening on :${port}`, 'Bootstrap');
}
bootstrap();
