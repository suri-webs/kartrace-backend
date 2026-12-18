import { Controller, Get } from '@nestjs/common';
import { RoomService } from './multiplayer/room.service';

@Controller()
export class HealthController {
  constructor(private readonly roomService: RoomService) {}

  @Get()
  getRoot() {
    return {
      service: 'cartoon-gp-multiplayer-backend',
      websocketPath: '/ws',
      ...this.roomService.getStats(),
    };
  }

  @Get('health')
  getHealth() {
    return {
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      ...this.roomService.getStats(),
    };
  }
}
