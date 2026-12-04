/**
 * Moneyfront — multiplayer game server
 * Express + Socket.IO, server-authoritative match logic
 *
 * Run: npm install && npm start
 * Opens on http://localhost:3000
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 30000,
  pingInterval: 10000
});

const PORT = process.env.PORT || 3000;

// ---- Serve the site from public/ with clean URLs (/game -> public/game.html), same as Vercel ----
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---- Match state ----
const MATCH_DURATION = 300; // seconds
const MAX_PLAYERS = 25;
const NPC_COUNT = 20;
const TICK_MS = 250;
const WIN_RATIO = 0.8;

class Match {
  constructor(id) {
    this.id = id;
    this.phase = 'lobby'; // lobby | spawning | playing | ended
    this.players = new Map(); // socketId → {id, name, auth, placed, alive, pool, land, bounty}
    this.npcs = [];
    this.startTime = null;
    this.elapsed = 0;
    this.tickInterval = null;
    this.mapSeed = Math.floor(Math.random() * 2e9) + 1;
    this.mapId = 'the-reach'; // default
    this.regions = []; // server-side region state: [{owner, terr}]
    this.totalRegions = 0;
  }

  addPlayer(socket, name, auth) {
    if (this.players.size >= MAX_PLAYERS) return false;
    const id = this.players.size; // 0-based, 0 is first human
    const player = {
      id,
      socketId: socket.id,
      name: name || 'Player ' + (id + 1),
      auth: auth || 'guest',
      placed: false,
      alive: true,
      pool: 10,
      land: 0,
      bounty: 1,
      npc: false
    };
    this.players.set(socket.id, player);
    console.log(`[Match ${this.id}] Player joined: ${player.name} (${auth}), seat ${id}`);
    return player;
  }

  removePlayer(socketId) {
    const p = this.players.get(socketId);
    if (!p) return;
    p.alive = false;
    p.pool = 0;
    this.players.delete(socketId);
    console.log(`[Match ${this.id}] Player left: ${p.name}`);
    // Release their regions back to neutral
    for (const r of this.regions) {
      if (r.owner === p.id) { r.owner = 255; p.land--; }
    }
  }

  spawnPlayer(socketId, regionId) {
    const p = this.players.get(socketId);
    if (!p || p.placed) return { ok: false, reason: 'Already placed' };
    if (regionId < 0 || regionId >= this.regions.length) return { ok: false, reason: 'Invalid region' };
    const r = this.regions[regionId];
    if (r.owner !== 255) return { ok: false, reason: 'Region taken' };
    if (r.terr !== 'grass') return { ok: false, reason: 'Must be grassland' };

    r.owner = p.id;
    p.placed = true;
    p.land = 1;
    p.pool = 10;

    // If all humans have placed, start the match
    const allPlaced = [...this.players.values()].every(pl => pl.placed);
    if (allPlaced && this.phase === 'spawning') {
      this.startPlay();
    }

    return { ok: true };
  }

  attack(socketId, regionId) {
    const p = this.players.get(socketId);
    if (!p || !p.alive || this.phase !== 'playing') return { ok: false };

    const r = this.regions[regionId];
    if (!r || r.owner === p.id) return { ok: false };

    // Check adjacency
    const adj = r.nb.some(n => this.regions[n].owner === p.id);
    if (!adj) return { ok: false, reason: 'Not adjacent' };

    const cost = { grass: 1, snow: 2, mountain: 3 }[r.terr] || 1;
    if (p.pool < cost + 1) return { ok: false, reason: 'Not enough troops' };

    const prev = r.owner;
    p.pool -= cost;
    r.owner = p.id;
    p.land++;

    let eliminated = null;
    if (prev !== 255) {
      // Find the previous owner
      const victim = this.findPlayerById(prev);
      if (victim) {
        victim.land--;
        if (victim.land <= 0 && victim.alive) {
          victim.alive = false;
          victim.pool = 0;
          eliminated = victim;
        }
      }
    }

    return { ok: true, cost, prev, eliminated: eliminated ? eliminated.name : null };
  }

  findPlayerById(id) {
    for (const p of this.players.values()) {
      if (p.id === id) return p;
    }
    for (const n of this.npcs) {
      if (n.id === id) return n;
    }
    return null;
  }

  startSpawning(regions) {
    this.regions = regions;
    this.totalRegions = regions.length;
    this.phase = 'spawning';

    // Place NPCs
    const candidates = [];
    for (let k = 0; k < regions.length; k++) {
      if (regions[k].owner === 255 && regions[k].terr === 'grass') candidates.push(k);
    }
    // Shuffle
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }

    const humanCount = this.players.size;
    let npcId = humanCount;
    const used = new Set();

    for (const k of candidates) {
      if (this.npcs.length >= NPC_COUNT) break;
      // Min distance check
      let ok = true;
      for (const u of used) {
        const dx = regions[k].cx - regions[u].cx;
        const dy = regions[k].cy - regions[u].cy;
        if (Math.sqrt(dx * dx + dy * dy) < 30) { ok = false; break; }
      }
      if (!ok) continue;

      const npc = {
        id: npcId++,
        name: ['Rook', 'Vex', 'Mako', 'Juno', 'Sable', 'Orin', 'Kestrel', 'Brix', 'Tarn', 'Lyra',
               'Dune', 'Halo', 'Quill', 'Ember', 'Ridge', 'Nova', 'Pike', 'Zeph', 'Marl', 'Cinder'][this.npcs.length % 20],
        placed: true,
        alive: true,
        pool: 10,
        land: 1,
        bounty: 0,
        npc: true,
        aggr: 0.3 + Math.random() * 0.6,
        next: 1500 + this.npcs.length * 90
      };
      regions[k].owner = npc.id;
      this.npcs.push(npc);
      used.add(k);
    }

    console.log(`[Match ${this.id}] Spawning phase, ${this.npcs.length} NPCs placed`);
  }

  startPlay() {
    this.phase = 'playing';
    this.startTime = Date.now();
    this.elapsed = 0;
    console.log(`[Match ${this.id}] Match started`);

    this.tickInterval = setInterval(() => this.tick(), TICK_MS);
  }

  tick() {
    if (this.phase !== 'playing') return;
    this.elapsed += TICK_MS;

    // Troop growth
    const counts = {};
    for (const r of this.regions) {
      if (r.owner !== 255) {
        if (!counts[r.owner]) counts[r.owner] = { grow: 0, cnt: 0 };
        counts[r.owner].grow += { grass: 1, snow: 0.6, mountain: 0.35 }[r.terr] || 1;
        counts[r.owner].cnt++;
      }
    }

    const allPlayers = [...this.players.values(), ...this.npcs];
    for (const p of allPlayers) {
      if (!p.alive) continue;
      const c = counts[p.id];
      if (!c) continue;
      const maxPool = 20 + c.cnt * 5;
      if (p.pool < maxPool) p.pool = Math.min(maxPool, p.pool + 0.15 * c.grow);

      // NPC AI
      if (p.npc && this.elapsed >= p.next) {
        p.next = this.elapsed + 600 + Math.random() * 800;
        this.npcAct(p);
      }
    }

    // Check win/lose
    const win = Math.ceil(this.totalRegions * WIN_RATIO);
    const alive = allPlayers.filter(p => p.alive);
    let ended = false;

    if (this.elapsed >= MATCH_DURATION * 1000) ended = true;
    if (alive.length <= 1) ended = true;
    for (const p of alive) {
      if (p.land >= win) { ended = true; break; }
    }

    if (ended) this.endMatch();

    // Broadcast state
    this.broadcastState();
  }

  npcAct(npc) {
    // Find adjacent regions to expand into
    const adj = new Set();
    for (let k = 0; k < this.regions.length; k++) {
      if (this.regions[k].owner === npc.id) {
        for (const n of this.regions[k].nb) {
          if (this.regions[n].owner !== npc.id) adj.add(n);
        }
      }
    }

    let best = -1, bs = -1;
    for (const n of adj) {
      const r = this.regions[n];
      const cost = { grass: 1, snow: 2, mountain: 3 }[r.terr] || 1;
      if (npc.pool < cost + 1) continue;
      const isNeutral = r.owner === 255;
      const val = isNeutral ? 1.5 : 0.8;
      const sc = val / cost + (r.terr === 'grass' ? 0.3 : 0) + Math.random() * 0.15;
      if (sc > bs) { bs = sc; best = n; }
    }

    if (best >= 0) {
      const r = this.regions[best];
      const cost = { grass: 1, snow: 2, mountain: 3 }[r.terr] || 1;
      const prev = r.owner;
      npc.pool -= cost;
      r.owner = npc.id;
      npc.land++;

      if (prev !== 255) {
        const victim = this.findPlayerById(prev);
        if (victim) {
          victim.land--;
          if (victim.land <= 0 && victim.alive) {
            victim.alive = false;
            victim.pool = 0;
          }
        }
      }
    }
  }

  endMatch() {
    this.phase = 'ended';
    if (this.tickInterval) clearInterval(this.tickInterval);

    const allPlayers = [...this.players.values(), ...this.npcs];
    const results = allPlayers
      .filter(p => p.placed)
      .sort((a, b) => b.land - a.land || b.pool - a.pool)
      .map(p => ({ name: p.name, land: p.land, troops: Math.floor(p.pool), alive: p.alive, npc: p.npc }));

    console.log(`[Match ${this.id}] Match ended after ${Math.floor(this.elapsed / 1000)}s`);
    io.to(this.id).emit('match:end', { results, duration: Math.floor(this.elapsed / 1000) });
  }

  broadcastState() {
    const allPlayers = [...this.players.values(), ...this.npcs];
    const state = {
      elapsed: this.elapsed,
      players: allPlayers.map(p => ({
        id: p.id, name: p.name, land: p.land, troops: Math.floor(p.pool),
        alive: p.alive, npc: p.npc
      })),
      regions: this.regions.map(r => r.owner)
    };
    io.to(this.id).emit('match:state', state);
  }

  getInfo() {
    return {
      id: this.id,
      phase: this.phase,
      players: this.players.size,
      maxPlayers: MAX_PLAYERS,
      mapId: this.mapId,
      elapsed: this.elapsed
    };
  }
}

// ---- Match management ----
let currentMatch = new Match('match-1');

io.on('connection', (socket) => {
  console.log(`[Server] Socket connected: ${socket.id}`);

  socket.on('lobby:join', ({ name, auth }) => {
    const player = currentMatch.addPlayer(socket, name, auth);
    if (!player) {
      socket.emit('lobby:full');
      return;
    }
    socket.join(currentMatch.id);
    socket.emit('lobby:joined', { playerId: player.id, match: currentMatch.getInfo() });
    io.to(currentMatch.id).emit('lobby:update', currentMatch.getInfo());
  });

  socket.on('match:spawn', ({ regionId }) => {
    const result = currentMatch.spawnPlayer(socket.id, regionId);
    socket.emit('match:spawn:result', result);
    if (result.ok) {
      currentMatch.broadcastState();
    }
  });

  socket.on('match:attack', ({ regionId }) => {
    const result = currentMatch.attack(socket.id, regionId);
    socket.emit('match:attack:result', result);
    if (result.ok) {
      currentMatch.broadcastState();
    }
  });

  socket.on('match:start', ({ regions }) => {
    // First player to send regions data initializes the map
    if (currentMatch.phase === 'lobby' && regions) {
      currentMatch.startSpawning(regions);
      io.to(currentMatch.id).emit('match:phase', { phase: 'spawning' });
    }
  });

  socket.on('disconnect', () => {
    console.log(`[Server] Socket disconnected: ${socket.id}`);
    currentMatch.removePlayer(socket.id);
    io.to(currentMatch.id).emit('lobby:update', currentMatch.getInfo());

    // If match is empty and ended, create a new one
    if (currentMatch.players.size === 0 && currentMatch.phase === 'ended') {
      currentMatch = new Match('match-' + Date.now());
      console.log(`[Server] New match created: ${currentMatch.id}`);
    }
  });
});

// ---- Start server ----
server.listen(PORT, () => {
  console.log(`\n  Moneyfront server running on http://localhost:${PORT}\n`);
  console.log(`  Home:  http://localhost:${PORT}/`);
  console.log(`  Game:  http://localhost:${PORT}/game`);
  console.log(`  Login: http://localhost:${PORT}/login\n`);
});
