import { Module } from '@nestjs/common';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';
import { ChannelsService } from '../channels/channels.service';
import { ChannelsModule } from '../channels/channels.module';
import { SocketGateway } from './socket.gateway';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [ChannelsModule, AuthModule],
  controllers: [ConversationsController],
  providers: [ConversationsService, SocketGateway],
  exports: [ConversationsService],
})
export class ConversationsModule {}
