const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const $ = (id) => document.getElementById(id);
const trackSamples = [];
const keys = {};
let raceMode = "menu";
let socket = null;
let playerId = null;
let roomCode = null;
let isHost = false;
let roomPhase = "waiting";
let roomStartAt = 0;
let multiplayerCars = [];
const raceCars = [
  { name: "VER", color: "#4b55d9" },
  { name: "NOR", color: "#ff8700" },
  { name: "LEC", color: "#dc1f26" },
  { name: "PIA", color: "#ff8700" },
  { name: "RUS", color: "#27a8b9" },
  { name: "SAI", color: "#dc1f26" },
  { name: "HAM", color: "#27a8b9" },
];

const state = {
  started: false,
  finished: false,
  countdown: 4,
  countdownTimer: 0,
  lap: 1,
  laps: 3,
  lapStart: 0,
  bestLap: Infinity,
  raceStart: 0,
  ers: 100,
};

const player = {
  x: 0, y: 0, angle: 0, speed: 0,
  progress: 0, lapProgress: 0, laps: 0,
};

const ai = raceCars.map((car, i) => ({
  ...car,
  progress: i * 0.011 + 0.04,
  speed: 0.00018 + i * 0.000002,
  offset: (i - 3) * 18,
  lap: 0,
}));

function trackPoint(t) {
  const x = 550 + 420 * Math.cos(t) + 28 * Math.cos(2 * t);
  const y = 350 + 250 * Math.sin(t) + 66 * Math.sin(2 * t);
  return { x, y };
}

function trackAngle(t) {
  const p1 = trackPoint(t - 0.001);
  const p2 = trackPoint(t + 0.001);
  return Math.atan2(p2.y - p1.y, p2.x - p1.x);
}

for (let i = 0; i <= 3600; i++) {
  const t = i / 3600 * Math.PI * 2;
  trackSamples.push({ t, ...trackPoint(t) });
}

function nearestTrack(x, y) {
  let best = null;
  let bestDistance = Infinity;
  for (let i = 0; i < trackSamples.length; i++) {
    const p = trackSamples[i];
    const dx = p.x - x;
    const dy = p.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDistance) {
      bestDistance = d2;
      best = i;
    }
  }
  return { index: best, distance: Math.sqrt(bestDistance), sample: trackSamples[best] };
}

function reset() {
  const startT = -Math.PI / 2;
  const p = trackPoint(startT);
  player.x = p.x - 8;
  player.y = p.y + 32;
  player.angle = trackAngle(startT);
  player.speed = 0;
  player.progress = 0.75;
  player.lapProgress = 0;
  player.laps = 0;
  state.started = false;
  state.finished = false;
  state.countdown = 4;
  state.countdownTimer = 0;
  state.lap = 1;
  state.lapStart = 0;
  state.bestLap = Infinity;
  state.ers = 100;
  ai.forEach((car, i) => {
    car.progress = i * 0.011 + 0.04;
    car.lap = 0;
  });
  $("finish").classList.add("hidden");
  $("countdown").textContent = "";
  $("lap").textContent = "1";
  $("bestLap").textContent = "--:--.---";
  $("currentLap").textContent = "--:--.---";
}

function formatTime(ms) {
  if (!Number.isFinite(ms)) return "--:--.---";
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor(ms / 1000) % 60;
  const millis = Math.floor(ms % 1000);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function updatePlayer(dt, now) {
  if (raceMode === "multiplayer") {
    sendInput();
    return;
  }
  if (!state.started || state.finished) return;

  const throttle = keys.ArrowUp || keys.KeyW || keys.TouchThrottle;
  const brake = keys.ArrowDown || keys.KeyS || keys.TouchBrake;
  const left = keys.ArrowLeft || keys.KeyA || keys.TouchLeft;
  const right = keys.ArrowRight || keys.KeyD || keys.TouchRight;
  const near = nearestTrack(player.x, player.y);
  const offTrack = near.distance > 82;

  if (throttle) player.speed += (offTrack ? 280 : 520) * dt;
  if (brake) player.speed -= 760 * dt;

  const boosting = keys.ShiftLeft || keys.Space;
  if (boosting && throttle && state.ers > 0 && player.speed > 40) {
    player.speed += 390 * dt;
    state.ers = Math.max(0, state.ers - 24 * dt);
  } else {
    state.ers = Math.min(100, state.ers + 7 * dt);
  }

  const maxSpeed = offTrack ? 100 : 330;
  player.speed -= (offTrack ? 260 : 72) * dt;
  player.speed = Math.max(-70, Math.min(maxSpeed, player.speed));

  const steer = (right ? 1 : 0) - (left ? 1 : 0);
  if (Math.abs(player.speed) > 3) {
    const steerScale = Math.min(1.5, 0.55 + Math.abs(player.speed) / 220);
    player.angle += steer * 1.55 * steerScale * dt * (player.speed >= 0 ? 1 : -1);
  }

  player.x += Math.cos(player.angle) * player.speed * dt;
  player.y += Math.sin(player.angle) * player.speed * dt;

  const sampleIndex = nearestTrack(player.x, player.y).index;
  const rawProgress = sampleIndex / 3600;
  let delta = rawProgress - player.progress;
  if (delta > 0.5) delta -= 1;
  if (delta < -0.5) delta += 1;
  if (delta > 0.002 && delta < 0.08) player.progress = rawProgress;
  if (delta < -0.002 && delta > -0.08) player.progress = rawProgress;

  if (player.progress < 0.08 && player.lapProgress > 0.92) {
    const lapTime = now - state.lapStart;
    if (lapTime > 30000) {
      state.bestLap = Math.min(state.bestLap, lapTime);
      $("bestLap").textContent = formatTime(state.bestLap);
      player.laps++;
      state.lap++;
      state.lapStart = now;
      if (player.laps >= state.laps) finishRace();
      else $("lap").textContent = String(state.lap);
    }
  }
  player.lapProgress = player.progress;

  $("status").textContent = offTrack ? "RUNNING WIDE" : "TRACK CLEAR";
  $("status").style.borderColor = offTrack ? "#f3ba36" : "#43cda0";
  $("currentLap").textContent = formatTime(now - state.lapStart);
}

function updateAI(dt) {
  if (raceMode !== "solo") return;
  if (!state.started || state.finished) return;
  ai.forEach((car, i) => {
    car.progress = (car.progress + car.speed * dt * (1 + i * 0.018)) % 1;
  });
}

function finishRace() {
  state.finished = true;
  const leaderboard = getLeaderboard();
  const pos = leaderboard.findIndex((entry) => entry.name === "YOU") + 1;
  $("finishTitle").textContent = `${positionSuffix(pos)} place · ${formatTime(performance.now() - state.raceStart)}`;
  $("finish").classList.remove("hidden");
}

function positionSuffix(pos) {
  if (pos === 1) return "1st";
  if (pos === 2) return "2nd";
  if (pos === 3) return "3rd";
  return `${pos}th`;
}

function getLeaderboard() {
  return [
    { name: "YOU", progress: player.progress + player.laps, color: "#e21b2d", player: true },
    ...ai.map((car) => ({ name: car.name, progress: car.progress + car.lap, color: car.color })),
  ].sort((a, b) => b.progress - a.progress);
}

function updateHUD(now) {
  const kmh = Math.round(Math.abs(player.speed) * 0.72);
  $("speed").textContent = kmh;
  let gear = "N";
  if (kmh > 0) gear = Math.min(8, Math.max(1, Math.ceil(kmh / 38)));
  $("gear").textContent = gear;
  $("rpm").style.width = `${Math.min(100, ((kmh % 38) / 38) * 100)}%`;
  $("ers").style.width = `${state.ers}%`;
  $("ersText").textContent = `${Math.round(state.ers)}%`;

  const board = getLeaderboard();
  const pos = board.findIndex((entry) => entry.player) + 1;
  $("position").textContent = pos;
  $("leaderboard").innerHTML = board.slice(0, 8).map((entry, i) =>
    `<div class="leaderboard-row ${entry.player ? "player" : ""}" style="--driver:${entry.color}">
      <b>${i + 1}</b><span>${entry.name}</span><span>${entry.player ? "YOU" : "±" + (i + 1)}</span>
    </div>`
  ).join("");
}

function drawTrack() {
  ctx.fillStyle = "#202d22";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = "#5a625c";
  ctx.lineWidth = 140;
  ctx.lineCap = "round";
  ctx.beginPath();
  trackSamples.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath();
  ctx.stroke();

  ctx.strokeStyle = "#30343a";
  ctx.lineWidth = 112;
  ctx.stroke();

  ctx.setLineDash([12, 12]);
  ctx.strokeStyle = "rgba(255,255,255,.5)";
  ctx.lineWidth = 2;
  ctx.setLineDash([14, 14]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.save();
  ctx.translate(trackPoint(-Math.PI / 2).x, trackPoint(-Math.PI / 2).y);
  ctx.rotate(trackAngle(-Math.PI / 2));
  ctx.fillStyle = "#111";
  ctx.fillRect(-4, -56, 8, 112);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 2; col++) {
      ctx.fillStyle = (row + col) % 2 ? "#ededed" : "#171717";
      ctx.fillRect(-4 + col * 4, -56 + row * 14, 4, 14);
    }
  }
  ctx.restore();

  ctx.strokeStyle = "#b8bec0";
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 2;
  ctx.beginPath();
  trackSamples.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath();
  ctx.stroke();
  ctx.globalAlpha = 1;

  drawKerbs();
}

function drawKerbs() {
  for (let i = 0; i < 3600; i += 25) {
    const t = i / 3600 * Math.PI * 2;
    const p = trackPoint(t);
    const angle = trackAngle(t);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(angle);
    ctx.fillStyle = i % 50 ? "#e8e8e8" : "#e21b2d";
    ctx.fillRect(-8, -68, 16, 10);
    ctx.fillRect(-8, 58, 16, 10);
    ctx.restore();
  }
}

function pointAtProgress(progress, offset) {
  const t = progress * Math.PI * 2;
  const p = trackPoint(t);
  const angle = trackAngle(t);
  return {
    x: p.x + Math.cos(angle + Math.PI / 2) * offset,
    y: p.y + Math.sin(angle + Math.PI / 2) * offset,
    angle,
  };
}

function drawCar(x, y, angle, color, isPlayer = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = "rgba(0,0,0,.42)";
  ctx.beginPath();
  ctx.ellipse(0, 3, 21, 12, 0, 0, Math.PI * 2);
  ctx.fill();

  if (isPlayer) {
    ctx.shadowColor = "rgba(255,255,255,.7)";
    ctx.shadowBlur = 9;
  }

  // Wide slick tyres sit outside the narrow chassis.
  ctx.fillStyle = "#090a0b";
  ctx.fillRect(-14, -12, 9, 7);
  ctx.fillRect(8, -12, 9, 7);
  ctx.fillRect(-14, 5, 9, 7);
  ctx.fillRect(8, 5, 9, 7);
  ctx.fillStyle = "#34383c";
  ctx.fillRect(-12, -11, 5, 1);
  ctx.fillRect(10, -11, 5, 1);
  ctx.fillRect(-12, 10, 5, 1);
  ctx.fillRect(10, 10, 5, 1);

  // Rear wing, endplates, and front wing.
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#17191d";
  ctx.fillRect(-19, -10, 4, 20);
  ctx.fillRect(-20, -12, 7, 2);
  ctx.fillRect(-20, 10, 7, 2);
  ctx.fillStyle = color;
  ctx.fillRect(15, -12, 3, 24);
  ctx.fillStyle = "#e7e9eb";
  ctx.fillRect(16, -13, 6, 2);
  ctx.fillRect(16, 11, 6, 2);

  // Main body, tapering to a pointed nose at the front.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-16, -5);
  ctx.lineTo(-11, -8);
  ctx.lineTo(-3, -7);
  ctx.lineTo(3, -5);
  ctx.lineTo(12, -4);
  ctx.lineTo(20, -1.5);
  ctx.lineTo(20, 1.5);
  ctx.lineTo(12, 4);
  ctx.lineTo(3, 5);
  ctx.lineTo(-3, 7);
  ctx.lineTo(-11, 8);
  ctx.lineTo(-16, 5);
  ctx.closePath();
  ctx.fill();

  // Sidepod inlets and the centreline highlight.
  ctx.fillStyle = "rgba(10,12,15,.72)";
  ctx.fillRect(-7, -6, 8, 3);
  ctx.fillRect(-7, 3, 8, 3);
  ctx.strokeStyle = "rgba(255,255,255,.72)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-13, 0);
  ctx.lineTo(17, 0);
  ctx.stroke();

  // Open cockpit and seated driver.
  ctx.fillStyle = "#111820";
  ctx.beginPath();
  ctx.ellipse(-2.5, 0, 7.2, 4.8, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#252b32";
  ctx.beginPath();
  ctx.ellipse(-4.2, 0, 3.8, 2.8, 0, 0, Math.PI * 2);
  ctx.fill();

  // Arms reach forward to the steering wheel; gloves sit just ahead of the helmet.
  ctx.strokeStyle = "#c5cbd0";
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-2, -2);
  ctx.lineTo(2, -3.2);
  ctx.lineTo(4.5, -2.3);
  ctx.moveTo(-2, 2);
  ctx.lineTo(2, 3.2);
  ctx.lineTo(4.5, 2.3);
  ctx.stroke();
  ctx.fillStyle = isPlayer ? "#fff0bc" : "#e4e6e8";
  ctx.beginPath();
  ctx.arc(4.5, -2.3, 1.15, 0, Math.PI * 2);
  ctx.arc(4.5, 2.3, 1.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#aeb5bd";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(5.2, 0, 2.1, -1.05, 1.05);
  ctx.stroke();

  // Helmet shell, team-colour crown stripe, and dark reflective visor.
  const helmet = ctx.createRadialGradient(-4.2, -1.8, 0.4, -3.4, 0, 4.8);
  helmet.addColorStop(0, "#ffffff");
  helmet.addColorStop(0.55, "#dce1e6");
  helmet.addColorStop(1, "#7f8993");
  ctx.fillStyle = helmet;
  ctx.beginPath();
  ctx.ellipse(-3.5, 0, 4.3, 3.45, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#f4f6f7";
  ctx.lineWidth = 0.6;
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  ctx.moveTo(-6.2, -2.3);
  ctx.quadraticCurveTo(-3.7, -3.5, -1.4, -2.4);
  ctx.stroke();

  const visor = ctx.createLinearGradient(-1.5, -1.8, 1.4, 1.8);
  visor.addColorStop(0, "#557284");
  visor.addColorStop(0.45, "#172b38");
  visor.addColorStop(1, "#070e14");
  ctx.fillStyle = visor;
  ctx.beginPath();
  ctx.moveTo(-1.3, -2.15);
  ctx.quadraticCurveTo(1.2, -1.8, 1.1, 0);
  ctx.quadraticCurveTo(1.2, 1.8, -1.3, 2.15);
  ctx.quadraticCurveTo(-0.15, 0, -1.3, -2.15);
  ctx.fill();
  ctx.strokeStyle = "rgba(227,244,255,.82)";
  ctx.lineWidth = 0.65;
  ctx.beginPath();
  ctx.moveTo(-0.7, -1.55);
  ctx.quadraticCurveTo(0.2, -1.2, 0.45, -0.5);
  ctx.stroke();

  // Protective halo rails frame the helmet.
  ctx.strokeStyle = "#d9dde1";
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(-8, -4);
  ctx.quadraticCurveTo(-1, -6.5, 4, -3);
  ctx.moveTo(-8, 4);
  ctx.quadraticCurveTo(-1, 6.5, 4, 3);
  ctx.stroke();

  // Small rear light and team-colour side marking.
  ctx.fillStyle = "#ff3037";
  ctx.fillRect(-17, -2, 2, 4);
  ctx.fillStyle = "rgba(255,255,255,.88)";
  ctx.fillRect(4, -1, 5, 2);

  if (isPlayer) {
    ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-15, -5);
    ctx.lineTo(-11, -8);
    ctx.lineTo(-3, -7);
    ctx.lineTo(3, -5);
    ctx.lineTo(12, -4);
    ctx.lineTo(20, -1.5);
    ctx.lineTo(20, 1.5);
    ctx.lineTo(12, 4);
    ctx.lineTo(3, 5);
    ctx.lineTo(-3, 7);
    ctx.lineTo(-11, 8);
    ctx.lineTo(-15, 5);
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

function draw() {
  drawTrack();
  if (raceMode === "multiplayer" && multiplayerCars.length) {
    multiplayerCars.forEach((entry, index) => {
      const car = entry.car;
      const t = car.progress * Math.PI * 2;
      const p = trackPoint(t);
      const angle = trackAngle(t);
      const lateral = index % 2 ? 18 : -18;
      const colors = ["#e21b2d", "#4b55d9", "#ff8700", "#27a8b9", "#dc1f26", "#f0e68c", "#c55ac2", "#43cda0"];
      drawCar(
        car.x,
        car.y,
        car.angle,
        colors[index % colors.length],
        entry.id === playerId
      );
    });
    return;
  }
  ai.forEach((car) => {
    const p = pointAtProgress(car.progress, car.offset);
    drawCar(p.x, p.y, p.angle, car.color);
  });
  drawCar(player.x, player.y, player.angle, "#e21b2d", true);
}

let lastTime = performance.now();
function loop(now) {
  const dt = Math.min(0.032, (now - lastTime) / 1000);
  lastTime = now;

  if (raceMode === "solo" && !state.started && !state.finished) {
    state.countdownTimer += dt;
    const n = 4 - Math.floor(state.countdownTimer);
    if (n > 0) $("countdown").textContent = n === 4 ? "3" : n;
    if (n <= 0) {
      $("countdown").textContent = "GO";
      if (state.countdownTimer > 1.3) {
        $("countdown").textContent = "";
        state.started = true;
        state.raceStart = now;
        state.lapStart = now;
      }
    }

    if (raceMode === "multiplayer" && roomPhase === "countdown") {
      const remaining = roomStartAt - now;
      if (remaining > 3000) $("countdown").textContent = "3";
      else if (remaining > 2000) $("countdown").textContent = "2";
      else if (remaining > 1000) $("countdown").textContent = "1";
      else if (remaining > 0) $("countdown").textContent = "GO";
      else $("countdown").textContent = "";
    } else if (raceMode === "multiplayer" && roomPhase === "racing") {
      $("countdown").textContent = "";
    }
  }

  updatePlayer(dt, now);
  updateAI(dt);
  updateHUD(now);
  draw();
  requestAnimationFrame(loop);
}

window.addEventListener("keydown", (e) => {
  keys[e.code] = true;
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
});
window.addEventListener("keyup", (e) => { keys[e.code] = false; });

function bindTouch(id, key) {
  const el = $(id);
  const on = (e) => { e.preventDefault(); keys[key] = true; };
  const off = (e) => { e.preventDefault(); keys[key] = false; };
  el.addEventListener("pointerdown", on);
  el.addEventListener("pointerup", off);
  el.addEventListener("pointercancel", off);
  el.addEventListener("pointerleave", off);
}
bindTouch("leftBtn", "TouchLeft");
bindTouch("rightBtn", "TouchRight");
bindTouch("brakeBtn", "TouchBrake");
bindTouch("throttleBtn", "TouchThrottle");

function showMenu() {
  $("menu").classList.remove("hidden");
  $("homeActions").classList.remove("hidden");
  $("lobby").classList.add("hidden");
}

function openSocket(onReady) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    onReady();
    return;
  }
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${protocol}//${location.host}`);
  socket.addEventListener("open", onReady);
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (message.type === "joined") {
      playerId = message.id;
      roomCode = message.code;
      $("roomCode").textContent = roomCode;
    } else if (message.type === "room") {
      roomPhase = message.phase;
      roomStartAt = message.startAt || 0;
      isHost = message.hostId === playerId;
      $("homeActions").classList.add("hidden");
      $("lobby").classList.remove("hidden");
      $("roomCode").textContent = message.code;
      const readyCount = message.players.filter((player) => player.ready).length;
      $("startRaceButton").disabled = !isHost || readyCount !== message.players.length;
      $("roomPlayers").innerHTML = message.players.map((player) =>
        `<div class="room-player"><span>${escapeHtml(player.name)}</span><span>${player.ready ? "READY" : "WAITING"}${player.host ? " · HOST" : ""}</span></div>`
      ).join("");

      if (roomPhase === "countdown") {
        raceMode = "multiplayer";
        $("menu").classList.add("hidden");
      } else if (roomPhase === "racing") {
        raceMode = "multiplayer";
        $("menu").classList.add("hidden");
        state.started = true;
      } else if (roomPhase === "finished") {
        $("finishEyebrow").textContent = "RACE COMPLETE";
        $("finishTitle").textContent = "Human multiplayer results";
        $("finish").classList.remove("hidden");
      }
    } else if (message.type === "race-state") {
      multiplayerCars = message.players;
      if (message.phase === "racing") state.started = true;
      if (message.phase === "finished") {
        $("finishEyebrow").textContent = "RACE COMPLETE";
        const position = multiplayerCars.findIndex((entry) => entry.id === playerId) + 1;
        $("finishTitle").textContent = `${positionSuffix(position)} place`;
        $("finish").classList.remove("hidden");
      }
      updateMultiplayerHUD();
    } else if (message.type === "error") {
      $("networkStatus").textContent = message.message;
    }
  });
  socket.addEventListener("close", () => {
    if (raceMode === "multiplayer") $("networkStatus").textContent = "Connection lost.";
  });
}

function socketSend(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = String(value);
  return element.innerHTML;
}

function sendInput() {
  socketSend({
    type: "input",
    input: {
      throttle: Boolean(keys.ArrowUp || keys.KeyW || keys.TouchThrottle),
      brake: Boolean(keys.ArrowDown || keys.KeyS || keys.TouchBrake),
      left: Boolean(keys.ArrowLeft || keys.KeyA || keys.TouchLeft),
      right: Boolean(keys.ArrowRight || keys.KeyD || keys.TouchRight),
      boost: Boolean(keys.ShiftLeft || keys.Space),
    },
  });
}

function updateMultiplayerHUD() {
  const local = multiplayerCars.find((entry) => entry.id === playerId);
  if (!local) return;
  const kmh = Math.round(Math.abs(local.car.speed || 0) * 0.72);
  $("speed").textContent = kmh;
  $("gear").textContent = kmh ? Math.min(8, Math.max(1, Math.ceil(kmh / 38))) : "N";
  $("lap").textContent = String(Math.min(3, (local.car.laps || 0) + 1));
  const position = multiplayerCars.findIndex((entry) => entry.id === playerId) + 1;
  $("position").textContent = position > 0 ? position : "-";
  $("leaderboard").innerHTML = multiplayerCars.slice(0, 8).map((entry, index) =>
    `<div class="leaderboard-row ${entry.id === playerId ? "player" : ""}" style="--driver:#e21b2d">
      <b>${index + 1}</b><span>${escapeHtml(entry.name)}</span><span>${entry.id === playerId ? "YOU" : ""}</span>
    </div>`
  ).join("");
  $("ers").style.width = `${local.car.ers || 0}%`;
  $("ersText").textContent = `${Math.round(local.car.ers || 0)}%`;
}

$("soloButton").addEventListener("click", () => {
  raceMode = "solo";
  state.started = false;
  state.finished = false;
  state.countdownTimer = 0;
  ai.forEach((car, i) => {
    car.progress = i * 0.011 + 0.04;
  });
  reset();
  $("menu").classList.add("hidden");
});

$("createRoomButton").addEventListener("click", () => {
  raceMode = "multiplayer";
  openSocket(() => socketSend({ type: "create", name: $("playerName").value }));
});

$("joinRoomButton").addEventListener("click", () => {
  raceMode = "multiplayer";
  const code = $("joinCodeInput").value.trim().toUpperCase();
  openSocket(() => socketSend({ type: "join", code, name: $("playerName").value }));
});

$("readyButton").addEventListener("click", () => {
  socketSend({ type: "ready", ready: true });
  $("readyButton").disabled = true;
  $("readyButton").textContent = "READY";
});

$("startRaceButton").addEventListener("click", () => socketSend({ type: "start" }));

$("leaveRoomButton").addEventListener("click", () => {
  socketSend({ type: "leave" });
  raceMode = "menu";
  multiplayerCars = [];
  roomCode = null;
  playerId = null;
  showMenu();
});

$("restart").addEventListener("click", () => {
  if (raceMode === "solo") reset();
  else showMenu();
});

reset();
requestAnimationFrame(loop);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/service-worker.js").catch((error) => {
    console.error("Service worker registration failed:", error);
  });
}
