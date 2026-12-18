import type { WebSocket } from 'ws';

export type RoomStatus = 'lobby' | 'countdown' | 'racing';

export interface RoomPlayer {
  id: string;
  name: string;
  carId: string;
  characterId: string;
  slot: number;
  color: number;
  ready: boolean;
  mic: boolean;
  finished: boolean;
  finishTimeMs: number;
}

export interface RaceRoom {
  code: string;
  hostId: string;
  trackId: string;
  totalLaps: number;
  aiFill: boolean;
  status: RoomStatus;
  claimedLootboxes: Set<string>;
  players: Map<string, RoomPlayer>;
}

export interface BotGridSlot {
  id: string;
  name: string;
  slot: number;
  color: number;
  pace: number;
}

export interface ConnectedClient {
  id: string;
  seq: number;
  socket: WebSocket;
  roomCode: string | null;
  lastSeenAt: number;
}

export interface SerializedRoom {
  code: string;
  hostId: string;
  trackId: string;
  totalLaps: number;
  aiFill: boolean;
  status: RoomStatus;
  players: RoomPlayer[];
}

export interface OpenRoomSummary {
  code: string;
  hostName: string;
  trackId: string;
  totalLaps: number;
  playerCount: number;
  maxPlayers: number;
  status: RoomStatus;
}
