"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const WebSocket = require("ws");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);
const ROOM_LIMIT = 8;
const rooms = new Map();

const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/game.js": ["game.js", "text/javascript; charset=utf-8"],
  "/service-worker.js": ["service-worker.js", "text/javascript; charset=utf-8"],
};

const server = http.createServer((req, res) => {
  const requestPath = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "") || "/";
  if (requestPath === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }
  const file = files[requestPath];
  if (!file) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  fs.readFile(path.join(__dirname, file[0]), (error, data) => {
    if (error) {
      res.writeHead(500);
      res.end("Server error");
      return;
    }
    res.writeHead(200, {
      "Content-Type": file[1],
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server, maxPayload: 2048 });

function trackPoint(t) {
  return {
    x: 550 + 420 * Math.cos(t) + 28 * Math.cos(2 * t),
    y: 350 + 250 * Math.sin(t) + 66 * Math.sin(2 * t),
  };
}

function trackAngle(t) {
  const a = trackPoint(t - 0.001);
  const b = trackPoint(t + 0.001);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

const trackSamples = Array.from({ length: 3600 }, (_, i) => {
  const t = i / 3600 * Math.PI * 2;
  return { ...trackPoint(t), t };
});

function nearestTrack(x, y) {
  let result = 0;
  let shortest = Infinity;
  for (let i = 0; i < trackSamples.length; i++) {
    const dx = trackSamples[i].x - x;
    const dy = trackSamples[i].y - y;
    const distance = dx * dx + dy * dy;
    if (distance < shortest) {
      shortest = distance;
      result = i;
    }
  }
  return { index: result, distance: Math.sqrt(shortest), sample: trackSamples[result] };
}

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 6 }, () =>
      chars[crypto.randomInt(chars.length)]
    ).join("");
  } while (rooms.has(code));
  return code;
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim().replace(/[<>]/g, "").slice(0, 16) : "";
  return name || "Racer";
}

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ ...message, serverNow: Date.now() }));
  }
}

function roomSnapshot(room) {
  return [...room.players.values()].map((player) => ({
    id: player.id,
    name: player.name,
    ready: player.ready,
    host: player.id === room.hostId,
  }));
}

function broadcastRoom(room) {
  const message = {
    type: "room",
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    startAt: room.startAt,
    players: roomSnapshot(room),
  };
  for (const player of room.players.values()) send(player.socket, message);
}

function removeSocket(socket) {
  const room = rooms.get(socket.roomCode);
  if (!room) return;
  room.players.delete(socket.playerId);
  socket.roomCode = null;
  socket.playerId = null;
  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
  if (room.phase === "countdown") {
    room.phase = "waiting";
    room.startAt = 0;
  }
  broadcastRoom(room);
}

function join(socket, code, name) {
  const room = rooms.get(code);
  if (!room) throw new Error("Room code not found.");
  if (room.phase !== "waiting") throw new Error("That race has already started.");
  if (room.players.size >= ROOM_LIMIT) throw new Error("The room is full.");

  const index = room.players.size;
  const progress = 0.75 + index * 0.008;
  const t = progress * Math.PI * 2;
  const point = trackPoint(t);
  const angle = trackAngle(t);
  const lateral = index % 2 ? 18 : -18;

  const player = {
    id: socket.id,
    name,
    ready: false,
    finished: false,
    laps: 0,
    lastLapAt: 0,
    lapProgress: progress,
    input: {},
    socket,
    car: {
      x: point.x + Math.cos(angle + Math.PI / 2) * lateral,
      y: point.y + Math.sin(angle + Math.PI / 2) * lateral,
      angle,
      speed: 0,
      progress,
      ers: 100,
    },
  };

  room.players.set(socket.id, player);
  socket.roomCode = code;
  socket.playerId = socket.id;
  send(socket, { type: "joined", id: socket.id, code });
  broadcastRoom(room);
}

function createRoom(socket, name) {
  if (socket.roomCode) throw new Error("Leave the current room first.");
  const code = makeCode();
  const room = { code, hostId: socket.id, phase: "waiting", startAt: 0, players: new Map() };
  rooms.set(code, room);
  join(socket, code, name);
}

function stepPlayer(player, dt, now) {
  if (player.finished) return;
  const car = player.car;
  const input = player.input;
  const offTrack = nearestTrack(car.x, car.y).distance > 82;
  if (input.throttle) car.speed += (offTrack ? 280 : 520) * dt;
  if (input.brake) car.speed = Math.max(0, car.speed - 760 * dt);
  if (input.boost && input.throttle && car.ers > 0 && car.speed > 40) {
    car.speed += 390 * dt;
    car.ers = Math.max(0, car.ers - 24 * dt);
  } else {
    car.ers = Math.min(100, car.ers + 7 * dt);
  }
  if (!input.throttle && !input.brake) {
    car.speed = Math.max(0, car.speed - (offTrack ? 260 : 72) * dt);
  }
  car.speed = Math.min(offTrack ? 100 : 330, car.speed);
  const steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (Math.abs(car.speed) > 3) {
    const scale = Math.min(1.5, 0.55 + Math.abs(car.speed) / 220);
    car.angle += steer * 1.55 * scale * dt * (car.speed >= 0 ? 1 : -1);
  }
  car.x += Math.cos(car.angle) * car.speed * dt;
  car.y += Math.sin(car.angle) * car.speed * dt;

  const nearest = nearestTrack(car.x, car.y);
  const rawProgress = nearest.index / 3600;
  if (nearest.distance > 24) {
    const dx = car.x - nearest.sample.x;
    const dy = car.y - nearest.sample.y;
    const scale = 24 / nearest.distance;
    car.x = nearest.sample.x + dx * scale;
    car.y = nearest.sample.y + dy * scale;
    car.progress = rawProgress;
  }
  const trackDirection = trackAngle(rawProgress * Math.PI * 2);
  const headingError = Math.atan2(
    Math.sin(car.angle - trackDirection),
    Math.cos(car.angle - trackDirection)
  );
  car.angle = trackDirection + Math.max(-0.16, Math.min(0.16, headingError));

  let delta = rawProgress - car.progress;
  if (delta > 0.5) delta -= 1;
  if (delta < -0.5) delta += 1;
  if (Math.abs(delta) > 0.002 && Math.abs(delta) < 0.08) car.progress = rawProgress;

  if (car.progress < 0.08 && player.lapProgress > 0.92 && now - player.lastLapAt > 30000) {
    player.laps++;
    player.lastLapAt = now;
    if (player.laps >= 3) {
      player.finished = true;
      car.speed = 0;
    }
  }
  player.lapProgress = car.progress;
}

function broadcastRace(room) {
  const players = [...room.players.values()]
    .map((player) => ({
      id: player.id,
      name: player.name,
      finished: player.finished,
      car: { ...player.car, laps: player.laps, ers: player.car.ers },
    }))
    .sort((a, b) => (b.car.laps + b.car.progress) - (a.car.laps + a.car.progress));
  for (const player of room.players.values()) {
    send(player.socket, { type: "race-state", phase: room.phase, players });
  }
}

wss.on("connection", (socket) => {
  socket.id = crypto.randomUUID();
  socket.on("message", (data) => {
    try {
      const message = JSON.parse(data.toString());
      if (message.type === "create") {
        createRoom(socket, cleanName(message.name));
      } else if (message.type === "join") {
        const code = typeof message.code === "string" ? message.code.trim().toUpperCase() : "";
        if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error("Enter a valid six-character room code.");
        join(socket, code, cleanName(message.name));
      } else {
        const room = rooms.get(socket.roomCode);
        const player = room?.players.get(socket.playerId);
        if (!room || !player) throw new Error("You are not in a room.");
        if (message.type === "ready") {
          if (room.phase !== "waiting") throw new Error("The race is no longer in the lobby.");
          player.ready = message.ready === true;
          broadcastRoom(room);
        } else if (message.type === "start") {
          if (socket.playerId !== room.hostId) throw new Error("Only the host can start.");
          if ([...room.players.values()].some((item) => !item.ready)) throw new Error("Everyone must be ready.");
          room.phase = "countdown";
          room.startAt = Date.now() + 5000;
          broadcastRoom(room);
        } else if (message.type === "input" && room.phase === "racing") {
          const input = message.input || {};
          player.input = {
            throttle: input.throttle === true,
            brake: input.brake === true,
            left: input.left === true,
            right: input.right === true,
            boost: input.boost === true,
          };
        } else if (message.type === "leave") {
          removeSocket(socket);
        }
      }
    } catch (error) {
      send(socket, { type: "error", message: error.message || "Invalid request." });
    }
  });
  socket.on("close", () => removeSocket(socket));
  socket.on("error", () => removeSocket(socket));
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.phase === "countdown" && now >= room.startAt) {
      room.phase = "racing";
      for (const player of room.players.values()) {
        player.lastLapAt = now;
        player.input = {};
      }
      broadcastRoom(room);
    }
    if (room.phase === "racing") {
      for (const player of room.players.values()) stepPlayer(player, 0.05, now);
      if ([...room.players.values()].every((player) => player.finished)) room.phase = "finished";
      broadcastRace(room);
    }
  }
}, 50);

server.listen(PORT, HOST, () => {
  console.log(`Apex Grand Prix listening on port ${PORT}`);
});
