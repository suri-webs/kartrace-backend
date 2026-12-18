import { Logger, OnModuleDestroy } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { ConnectedClient, RaceRoom } from './multiplayer.types';
import { RoomService } from './room.service';

@WebSocketGateway({ path: '/ws' })
export class MultiplayerGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger(MultiplayerGateway.name);
  private readonly socketToClient = new WeakMap<WebSocket, ConnectedClient>();
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(private readonly roomService: RoomService) {
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const client of this.roomService.clients.values()) {
        if (now - client.lastSeenAt > 35_000) {
          try {
            client.socket.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        if (client.socket.readyState === WebSocket.OPEN) {
          try {
            client.socket.ping();
          } catch {
            // ignore
          }
        }
      }
    }, 12_000);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  onModuleDestroy() {
    clearInterval(this.heartbeatTimer);
  }

  handleConnection(socket: WebSocket, _req?: IncomingMessage) {
    const rawSocket = (socket as unknown as { _socket?: { setNoDelay?: (b: boolean) => void } })._socket;
    rawSocket?.setNoDelay?.(true);

    const client = this.roomService.registerClient(socket);
    this.socketToClient.set(socket, client);

    this.sendJson(socket, {
      type: 'welcome',
      playerId: client.id,
      serverTs: Date.now(),
      rooms: this.roomService.getOpenRoomList(),
    });

    socket.on('pong', () => {
      client.lastSeenAt = Date.now();
    });

    socket.on('message', (data) => {
      const rawText = typeof data === 'string' ? data : data.toString('utf8');
      this.onRawMessage(client, rawText);
    });
  }

  handleDisconnect(socket: WebSocket) {
    const client = this.socketToClient.get(socket);
    if (!client) return;
    this.socketToClient.delete(socket);
    const { leftRoom, removedCode } = this.roomService.unregisterClient(client);
    if (leftRoom) {
      this.broadcastRoom(leftRoom, { type: 'player_left', playerId: client.id });
      this.broadcastRoom(leftRoom, {
        type: 'room_state',
        room: this.roomService.serializeRoom(leftRoom),
      });
    }
    if (removedCode) {
      this.broadcastLobby({
        type: 'room_list',
        rooms: this.roomService.getOpenRoomList(),
      });
    }
  }

  private sendJson(socket: WebSocket, payload: unknown) {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch (err) {
      this.logger.debug(`Failed writing socket frame: ${(err as Error)?.message}`);
    }
  }

  private broadcastLobby(payload: unknown) {
    const text = JSON.stringify(payload);
    for (const c of this.roomService.clients.values()) {
      if (!c.roomCode && c.socket.readyState === WebSocket.OPEN) {
        try {
          c.socket.send(text);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastRoom(
    room: RaceRoom,
    payload: unknown,
    exceptClientId: string | null = null,
  ) {
    const text = JSON.stringify(payload);
    for (const p of room.players.values()) {
      if (p.id === exceptClientId) continue;
      const peer = this.roomService.clients.get(p.id);
      if (peer && peer.socket.readyState === WebSocket.OPEN) {
        try {
          peer.socket.send(text);
        } catch {
          // ignore
        }
      }
    }
  }

  private onRawMessage(client: ConnectedClient, rawText: string) {
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    // Support both flat { type: '...', ... } and Nest { event: '...', data: { ... } }
    const msg: Record<string, any> =
      typeof parsed.event === 'string'
        ? { type: parsed.event, ...(parsed.data || {}) }
        : parsed;
    if (typeof msg.type !== 'string') return;

    client.lastSeenAt = Date.now();

    switch (msg.type) {
      case 'ping': {
        this.sendJson(client.socket, {
          type: 'pong',
          clientTs: Number(msg.clientTs) || Date.now(),
          serverTs: Date.now(),
        });
        break;
      }

      case 'list_rooms': {
        this.sendJson(client.socket, {
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'create_room': {
        const room = this.roomService.createRoom(client, msg);
        this.sendJson(client.socket, {
          type: 'room_state',
          room: this.roomService.serializeRoom(room),
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'join_room': {
        const res = this.roomService.joinRoom(client, msg.roomCode, msg);
        if (!res.ok) {
          this.sendJson(client.socket, { type: 'error_msg', message: res.error });
          return;
        }
        this.broadcastRoom(res.room, {
          type: 'room_state',
          room: this.roomService.serializeRoom(res.room),
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'leave_room': {
        const { leftRoom } = this.roomService.removeClientFromRoom(client);
        if (leftRoom) {
          this.broadcastRoom(leftRoom, {
            type: 'player_left',
            playerId: client.id,
          });
          this.broadcastRoom(leftRoom, {
            type: 'room_state',
            room: this.roomService.serializeRoom(leftRoom),
          });
        }
        this.sendJson(client.socket, { type: 'room_left' });
        this.sendJson(client.socket, {
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'update_player': {
        const room = this.roomService.updatePlayer(client, msg);
        if (!room) return;
        this.broadcastRoom(room, {
          type: 'room_state',
          room: this.roomService.serializeRoom(room),
        });
        break;
      }

      case 'update_room': {
        const room = this.roomService.updateRoom(client, msg);
        if (!room) return;
        this.broadcastRoom(room, {
          type: 'room_state',
          room: this.roomService.serializeRoom(room),
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'start_race': {
        const started = this.roomService.startRace(client);
        if (!started) return;
        this.broadcastRoom(started.room, {
          type: 'race_countdown',
          room: this.roomService.serializeRoom(started.room),
          bots: started.bots,
          countdownStartAt: started.countdownStartAt,
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'return_lobby': {
        const room = this.roomService.returnLobby(client);
        if (!room) return;
        this.broadcastRoom(room, {
          type: 'room_state',
          room: this.roomService.serializeRoom(room),
        });
        this.broadcastLobby({
          type: 'room_list',
          rooms: this.roomService.getOpenRoomList(),
        });
        break;
      }

      case 'player_state': {
        const room = this.roomService.getRoomForClient(client);
        if (!room || !room.players.has(client.id)) return;
        if (room.status === 'countdown') room.status = 'racing';
        msg.id = client.id;
        msg.serverTs = Date.now();
        this.broadcastRoom(room, msg, client.id);
        break;
      }

      case 'bot_states': {
        const room = this.roomService.getRoomForClient(client);
        if (!room || room.hostId !== client.id) return;
        this.broadcastRoom(room, msg, client.id);
        break;
      }

      case 'weapon_pickup': {
        const room = this.roomService.getRoomForClient(client);
        if (!room || !room.players.has(client.id)) return;
        const zoneIdx = Number(msg.zoneIdx);
        const ownerId = msg.ownerId || client.id;
        if (!this.roomService.claimLootbox(room, zoneIdx, ownerId)) return;
        this.broadcastRoom(room, {
          type: 'weapon_pickup',
          zoneIdx,
          ownerId,
          weaponId: msg.weaponId,
        });
        break;
      }

      case 'weapon_fire': {
        const room = this.roomService.getRoomForClient(client);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        this.broadcastRoom(
          room,
          {
            type: 'weapon_fire',
            ownerId: msg.ownerId || client.id,
            ownerName: msg.ownerName || player.name,
            weaponId: msg.weaponId,
            origin: msg.origin,
            dir: msg.dir,
            ownerVel: msg.ownerVel,
            targetId: msg.targetId || null,
          },
          client.id,
        );
        break;
      }

      case 'weapon_hit': {
        const room = this.roomService.getRoomForClient(client);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        this.broadcastRoom(
          room,
          {
            type: 'weapon_hit',
            shooterId: msg.shooterId || client.id,
            shooterName: msg.shooterName || player.name,
            targetId: msg.targetId,
            weaponId: msg.weaponId,
            dirX: Number(msg.dirX) || 0,
            dirZ: Number(msg.dirZ) || 1,
          },
          client.id,
        );
        break;
      }

      case 'car_bump': {
        const room = this.roomService.getRoomForClient(client);
        if (!room || !room.players.has(client.id)) return;
        const targetClient = this.roomService.clients.get(msg.targetId);
        if (targetClient && targetClient.roomCode === room.code) {
          this.sendJson(targetClient.socket, {
            type: 'car_bump',
            fromId: client.id,
            nx: Number(msg.nx) || 0,
            nz: Number(msg.nz) || 1,
            impulse: Number(msg.impulse) || 0,
            hitSpeed: Number(msg.hitSpeed) || 0,
          });
        }
        break;
      }

      case 'race_finish': {
        const room = this.roomService.getRoomForClient(client);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        player.finished = true;
        player.finishTimeMs = Number(msg.finishTimeMs) || 0;
        this.broadcastRoom(
          room,
          {
            type: 'peer_finish',
            playerId: client.id,
            finishTimeMs: player.finishTimeMs,
          },
          client.id,
        );
        this.broadcastRoom(room, {
          type: 'room_state',
          room: this.roomService.serializeRoom(room),
        });
        break;
      }

      case 'voice_state': {
        const room = this.roomService.getRoomForClient(client);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        player.mic = Boolean(msg.micEnabled);
        this.broadcastRoom(
          room,
          {
            type: 'voice_state',
            playerId: client.id,
            micEnabled: player.mic,
            speaking: Boolean(msg.speaking),
          },
          client.id,
        );
        break;
      }

      case 'voice_signal': {
        const room = this.roomService.getRoomForClient(client);
        if (!room || !room.players.has(client.id)) return;
        const targetClient = this.roomService.clients.get(msg.targetId);
        if (targetClient && targetClient.roomCode === room.code) {
          this.sendJson(targetClient.socket, {
            type: 'voice_signal',
            fromId: client.id,
            desc: msg.desc || null,
            candidate: msg.candidate || null,
          });
        }
        break;
      }

      default:
        break;
    }
  }
}
