import { Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  BotGridSlot,
  ConnectedClient,
  OpenRoomSummary,
  RaceRoom,
  RoomPlayer,
  SerializedRoom,
} from './multiplayer.types';

export const MAX_PLAYERS_PER_ROOM = 4;
const SLOT_COLORS = [0x2563eb, 0xdc2626, 0x059669, 0xd97706];
const BOT_NAMES = ['Horizon #2', 'Scuderia #7', 'Apex #14', 'Veloce #21'];
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

@Injectable()
export class RoomService {
  readonly clients = new Map<string, ConnectedClient>();
  readonly rooms = new Map<string, RaceRoom>();
  private nextClientSeq = 1;

  registerClient(socket: WebSocket): ConnectedClient {
    const seq = this.nextClientSeq++;
    const id = `p_${seq}_${crypto.randomBytes(2).toString('hex')}`;
    const client: ConnectedClient = {
      id,
      seq,
      socket,
      roomCode: null,
      lastSeenAt: Date.now(),
    };
    this.clients.set(id, client);
    return client;
  }

  unregisterClient(client: ConnectedClient): {
    leftRoom: RaceRoom | null;
    removedCode: string | null;
  } {
    this.clients.delete(client.id);
    return this.removeClientFromRoom(client);
  }

  getStats() {
    return {
      clients: this.clients.size,
      rooms: this.rooms.size,
    };
  }

  getOpenRoomList(): OpenRoomSummary[] {
    const list: OpenRoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.players.size === 0) continue;
      const host = room.players.get(room.hostId);
      list.push({
        code: room.code,
        hostName: host?.name || 'Host',
        trackId: room.trackId,
        totalLaps: room.totalLaps,
        playerCount: room.players.size,
        maxPlayers: MAX_PLAYERS_PER_ROOM,
        status: room.status,
      });
    }
    return list;
  }

  serializeRoom(room: RaceRoom): SerializedRoom {
    return {
      code: room.code,
      hostId: room.hostId,
      trackId: room.trackId,
      totalLaps: room.totalLaps,
      aiFill: room.aiFill,
      status: room.status,
      players: [...room.players.values()].map((p) => ({ ...p })),
    };
  }

  createRoom(
    client: ConnectedClient,
    opts: {
      name?: string;
      carId?: string;
      characterId?: string;
      trackId?: string;
      totalLaps?: number;
      aiFill?: boolean;
      mic?: boolean;
    },
  ): RaceRoom {
    this.removeClientFromRoom(client);
    const code = this.generateRoomCode();
    const cleanName = this.sanitizeName(opts.name, client.seq);
    const player: RoomPlayer = {
      id: client.id,
      name: cleanName,
      carId: String(opts.carId || 'cartoon_sports'),
      characterId: String(opts.characterId || 'racer_girl'),
      slot: 0,
      color: SLOT_COLORS[0],
      ready: true,
      mic: Boolean(opts.mic),
      finished: false,
      finishTimeMs: 0,
    };
    const room: RaceRoom = {
      code,
      hostId: client.id,
      trackId: String(opts.trackId || 'gp'),
      totalLaps: Math.max(1, Math.min(10, Number(opts.totalLaps) || 3)),
      aiFill: opts.aiFill !== undefined ? Boolean(opts.aiFill) : true,
      status: 'lobby',
      claimedLootboxes: new Set(),
      players: new Map([[client.id, player]]),
    };
    this.rooms.set(code, room);
    client.roomCode = code;
    return room;
  }

  joinRoom(
    client: ConnectedClient,
    roomCodeRaw: string,
    opts: { name?: string; carId?: string; characterId?: string; mic?: boolean },
  ): { ok: true; room: RaceRoom } | { ok: false; error: string } {
    const code = String(roomCodeRaw || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: `Room "${code}" not found.` };
    }
    if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
      return {
        ok: false,
        error: `Room "${code}" is full (max ${MAX_PLAYERS_PER_ROOM}).`,
      };
    }
    if (room.status !== 'lobby') {
      return { ok: false, error: `Room "${code}" race already in progress.` };
    }

    this.removeClientFromRoom(client);
    const slot = room.players.size;
    const player: RoomPlayer = {
      id: client.id,
      name: this.sanitizeName(opts.name, client.seq),
      carId: String(opts.carId || 'cartoon_sports'),
      characterId: String(opts.characterId || 'racer_girl'),
      slot,
      color: SLOT_COLORS[slot % SLOT_COLORS.length],
      ready: false,
      mic: Boolean(opts.mic),
      finished: false,
      finishTimeMs: 0,
    };
    room.players.set(client.id, player);
    client.roomCode = code;
    return { ok: true, room };
  }

  removeClientFromRoom(client: ConnectedClient): {
    leftRoom: RaceRoom | null;
    removedCode: string | null;
  } {
    const code = client.roomCode;
    if (!code) return { leftRoom: null, removedCode: null };
    client.roomCode = null;
    const room = this.rooms.get(code);
    if (!room) return { leftRoom: null, removedCode: code };

    room.players.delete(client.id);
    if (room.players.size === 0) {
      this.rooms.delete(code);
      return { leftRoom: null, removedCode: code };
    }
    if (room.hostId === client.id) {
      const nextHost = room.players.values().next().value;
      if (nextHost) room.hostId = nextHost.id;
    }
    this.reassignSlots(room);
    return { leftRoom: room, removedCode: code };
  }

  updatePlayer(
    client: ConnectedClient,
    patch: {
      name?: string;
      carId?: string;
      characterId?: string;
      ready?: boolean;
    },
  ): RaceRoom | null {
    if (!client.roomCode) return null;
    const room = this.rooms.get(client.roomCode);
    const player = room?.players.get(client.id);
    if (!room || !player) return null;

    if (typeof patch.name === 'string') {
      const cleaned = patch.name.trim().slice(0, 18);
      if (cleaned) player.name = cleaned;
    }
    if (typeof patch.carId === 'string') player.carId = patch.carId;
    if (typeof patch.characterId === 'string') {
      player.characterId = patch.characterId;
    }
    if (typeof patch.ready === 'boolean') player.ready = patch.ready;
    return room;
  }

  updateRoom(
    client: ConnectedClient,
    patch: { trackId?: string; totalLaps?: number; aiFill?: boolean },
  ): RaceRoom | null {
    if (!client.roomCode) return null;
    const room = this.rooms.get(client.roomCode);
    if (!room || room.hostId !== client.id) return null;

    if (typeof patch.trackId === 'string') room.trackId = patch.trackId;
    if (patch.totalLaps !== undefined) {
      room.totalLaps = Math.max(1, Math.min(10, Number(patch.totalLaps) || 3));
    }
    if (patch.aiFill !== undefined) room.aiFill = Boolean(patch.aiFill);
    return room;
  }

  startRace(client: ConnectedClient): {
    room: RaceRoom;
    bots: BotGridSlot[];
    countdownStartAt: number;
  } | null {
    if (!client.roomCode) return null;
    const room = this.rooms.get(client.roomCode);
    if (!room || room.hostId !== client.id) return null;

    room.status = 'countdown';
    room.claimedLootboxes.clear();
    this.reassignSlots(room);
    for (const p of room.players.values()) {
      p.finished = false;
      p.finishTimeMs = 0;
    }

    const bots: BotGridSlot[] = [];
    if (room.aiFill) {
      for (let s = room.players.size; s < MAX_PLAYERS_PER_ROOM; s++) {
        bots.push({
          id: `bot_${s}`,
          name: BOT_NAMES[s % BOT_NAMES.length],
          slot: s,
          color: SLOT_COLORS[s % SLOT_COLORS.length],
          pace: Math.max(0.92, 1.04 - s * 0.04),
        });
      }
    }

    const countdownStartAt = Date.now() + 260;
    return { room, bots, countdownStartAt };
  }

  returnLobby(client: ConnectedClient): RaceRoom | null {
    if (!client.roomCode) return null;
    const room = this.rooms.get(client.roomCode);
    if (!room || room.hostId !== client.id) return null;
    room.status = 'lobby';
    room.claimedLootboxes.clear();
    for (const p of room.players.values()) {
      p.finished = false;
      p.finishTimeMs = 0;
    }
    return room;
  }

  getRoomForClient(client: ConnectedClient): RaceRoom | null {
    if (!client.roomCode) return null;
    return this.rooms.get(client.roomCode) || null;
  }

  claimLootbox(room: RaceRoom, zoneIdx: number, ownerId: string): boolean {
    const claimKey =
      typeof ownerId === 'string' && ownerId.startsWith('bot_')
        ? `${zoneIdx}:${ownerId}`
        : String(zoneIdx);
    if (room.claimedLootboxes.has(claimKey)) return false;
    room.claimedLootboxes.add(claimKey);
    return true;
  }

  private reassignSlots(room: RaceRoom) {
    let idx = 0;
    for (const p of room.players.values()) {
      p.slot = idx;
      p.color = SLOT_COLORS[idx % SLOT_COLORS.length];
      idx++;
    }
  }

  private sanitizeName(name: string | undefined, seq: number): string {
    const trimmed = String(name || '').trim().slice(0, 18);
    return trimmed || `RACER-${seq}`;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 40; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return String(Math.floor(1000 + Math.random() * 8999));
  }
}
