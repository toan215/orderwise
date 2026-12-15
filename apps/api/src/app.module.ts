import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { SanitizeResponseInterceptor } from './common/sanitize.interceptor';
import { AuthModule } from './auth/auth.module';
import { ShopsModule } from './shops/shops.module';
import { ProductsModule } from './products/products.module';
import { InventoryModule } from './inventory/inventory.module';
import { OrdersModule } from './orders/orders.module';
import { ChannelsModule } from './channels/channels.module';
import { ConversationsModule } from './conversations/conversations.module';
import { WebChatModule } from './web-chat/web-chat.module';
import { AiModule } from './ai/ai.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    RedisModule,
    HealthModule,
    AuthModule,
    ShopsModule,
    ProductsModule,
    InventoryModule,
    OrdersModule,
    ChannelsModule,
    ConversationsModule,
    WebChatModule,
    AiModule,
  ],
  providers: [{ provide: APP_INTERCEPTOR, useClass: SanitizeResponseInterceptor }],
})
export class AppModule {}
