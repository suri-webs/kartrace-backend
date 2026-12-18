import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { RoomService } from './multiplayer/room.service';
import { MultiplayerGateway } from './multiplayer/multiplayer.gateway';

@Module({
  controllers: [HealthController],
  providers: [RoomService, MultiplayerGateway],
})
export class AppModule {}
