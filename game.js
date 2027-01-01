const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const $ = (id) => document.getElementById(id);
function resizeCanvas() {
  const bounds = canvas.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio || 1, 1.5);
  const width = Math.round(bounds.width * scale);
  const height = Math.round(bounds.height * scale);
  if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
    canvas.width = width;
    canvas.height = height;
  }
}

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
  progress: (0.775 + i * 0.012) % 1,
  speed: 0.026 + i * 0.0012,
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
  player.x = p.x;
  player.y = p.y;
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
    car.progress = (player.progress + 0.025 + i * 0.012) % 1;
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
  if (brake) player.speed = Math.max(0, player.speed - 760 * dt);

  const boosting = keys.ShiftLeft || keys.Space;
  if (boosting && throttle && state.ers > 0 && player.speed > 40) {
    player.speed += 390 * dt;
    state.ers = Math.max(0, state.ers - 24 * dt);
  } else {
    state.ers = Math.min(100, state.ers + 7 * dt);
  }

  const maxSpeed = offTrack ? 100 : 330;
  if (!throttle && !brake) {
    player.speed = Math.max(0, player.speed - (offTrack ? 260 : 72) * dt);
  }
  player.speed = Math.min(maxSpeed, player.speed);

  const steer = (right ? 1 : 0) - (left ? 1 : 0);
  if (Math.abs(player.speed) > 3) {
    const steerScale = Math.min(1.5, 0.55 + Math.abs(player.speed) / 220);
    player.angle += steer * 1.55 * steerScale * dt * (player.speed >= 0 ? 1 : -1);
  }

  player.x += Math.cos(player.angle) * player.speed * dt;
  player.y += Math.sin(player.angle) * player.speed * dt;

  const nearest = nearestTrack(player.x, player.y);
  let rawProgress = nearest.index / 3600;
  if (nearest.distance > 24) {
    const dx = player.x - nearest.sample.x;
    const dy = player.y - nearest.sample.y;
    const scale = 24 / nearest.distance;
    player.x = nearest.sample.x + dx * scale;
    player.y = nearest.sample.y + dy * scale;
    player.progress = rawProgress;
  }
  const trackDirection = trackAngle(rawProgress * Math.PI * 2);
  const headingError = Math.atan2(
    Math.sin(player.angle - trackDirection),
    Math.cos(player.angle - trackDirection)
  );
  player.angle = trackDirection + Math.max(-0.16, Math.min(0.16, headingError));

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
    const nextProgress = car.progress + car.speed * dt * (1 + i * 0.018);
    car.lap += Math.floor(nextProgress);
    car.progress = nextProgress % 1;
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

function drawRearCar(x, y, scale, color) {
  const width = Math.min(220, 76 * scale);
  const height = width * 0.64;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "rgba(0,0,0,.4)";
  ctx.beginPath();
  ctx.ellipse(0, height * 0.3, width * 0.7, height * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#090a0b";
  for (const axleY of [-0.2, 0.2]) {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(side * width * 0.4, axleY * height, width * 0.13, height * 0.24, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#686d72";
      ctx.beginPath();
      ctx.ellipse(side * width * 0.4, axleY * height, width * 0.045, height * 0.1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#090a0b";
    }
  }

  ctx.fillStyle = "#171b20";
  ctx.beginPath();
  ctx.moveTo(-width * 0.76, -height * 0.43);
  ctx.lineTo(width * 0.76, -height * 0.43);
  ctx.lineTo(width * 0.66, -height * 0.31);
  ctx.lineTo(-width * 0.66, -height * 0.31);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillRect(-width * 0.8, -height * 0.48, width * 1.6, height * 0.07);
  ctx.fillStyle = "#090a0b";
  ctx.fillRect(-width * 0.82, -height * 0.49, width * 0.08, height * 0.18);
  ctx.fillRect(width * 0.74, -height * 0.49, width * 0.08, height * 0.18);

  ctx.fillStyle = "#090a0b";
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-width * 0.3, height * 0.3);
  ctx.lineTo(-width * 0.27, -height * 0.04);
  ctx.lineTo(-width * 0.12, -height * 0.43);
  ctx.lineTo(width * 0.12, -height * 0.43);
  ctx.lineTo(width * 0.27, -height * 0.04);
  ctx.lineTo(width * 0.3, height * 0.3);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#1a1e23";
  ctx.beginPath();
  ctx.moveTo(-width * 0.76, height * 0.18);
  ctx.lineTo(-width * 0.33, height * 0.12);
  ctx.lineTo(-width * 0.27, -height * 0.03);
  ctx.lineTo(width * 0.27, -height * 0.03);
  ctx.lineTo(width * 0.33, height * 0.12);
  ctx.lineTo(width * 0.76, height * 0.18);
  ctx.lineTo(width * 0.76, height * 0.27);
  ctx.lineTo(-width * 0.76, height * 0.27);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "#08090b";
  ctx.lineWidth = Math.max(2, width * 0.035);
  ctx.beginPath();
  ctx.moveTo(-width * 0.18, -height * 0.25);
  ctx.quadraticCurveTo(0, -height * 0.36, width * 0.18, -height * 0.25);
  ctx.lineTo(width * 0.25, -height * 0.04);
  ctx.moveTo(-width * 0.18, -height * 0.25);
  ctx.lineTo(-width * 0.25, -height * 0.04);
  ctx.stroke();
  ctx.strokeStyle = "#626a72";
  ctx.lineWidth = Math.max(1, width * 0.012);
  ctx.beginPath();
  ctx.moveTo(0, -height * 0.36);
  ctx.lineTo(0, -height * 0.08);
  ctx.stroke();

  ctx.fillStyle = "#ff3037";
  ctx.fillRect(-width * 0.12, height * 0.2, width * 0.08, height * 0.07);
  ctx.fillRect(width * 0.04, height * 0.2, width * 0.08, height * 0.07);
  ctx.restore();
}

function drawCockpitBackground() {
  const width = canvas.width;
  const height = canvas.height;
  const horizon = height * 0.25;
  const sky = ctx.createLinearGradient(0, 0, 0, horizon + 80);
  sky.addColorStop(0, "#66a9d8");
  sky.addColorStop(0.72, "#c2d8d9");
  sky.addColorStop(1, "#e5d4ad");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#71866c";
  ctx.beginPath();
  ctx.moveTo(0, horizon + 28);
  for (let x = 0; x <= width; x += 55) {
    ctx.lineTo(x, horizon + 12 + Math.sin(x * 0.012) * 18 + Math.sin(x * 0.027) * 9);
  }
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  const ground = ctx.createLinearGradient(0, horizon + 30, 0, height);
  ground.addColorStop(0, "#56734d");
  ground.addColorStop(1, "#243529");
  ctx.fillStyle = ground;
  ctx.fillRect(0, horizon + 30, width, height - horizon - 30);
  return horizon;
}

function drawPerspectiveRoad(horizon) {
  const width = canvas.width;
  const height = canvas.height;
  const focalLength = Math.min(width, height) * 0.9;
  const nearDepth = focalLength * 58 / (width * 0.38);
  const cameraHeight = nearDepth * height * 0.48 / focalLength;
  const cameraRightX = -Math.sin(player.angle);
  const cameraRightY = Math.cos(player.angle);
  const segments = 90;
  const road = [];

  for (let i = 0; i <= segments; i++) {
    const distance = i / segments * 0.27;
    const t = ((player.progress + distance) % 1) * Math.PI * 2;
    const center = trackPoint(t);
    const dx = center.x - player.x;
    const dy = center.y - player.y;
    const side = dx * cameraRightX + dy * cameraRightY;
    const depth = nearDepth + (i / segments) * nearDepth * 26;
    const scale = focalLength / depth;
    const screenX = width / 2 + side * scale;
    const screenY = horizon + focalLength * cameraHeight / depth;
    road.push({
      x: screenX,
      y: screenY,
      left: screenX - 58 * scale,
      right: screenX + 58 * scale,
      kerbLeft: screenX - 70 * scale,
      kerbRight: screenX + 70 * scale,
      scale,
      distance,
    });
  }

  for (let i = segments - 1; i >= 0; i--) {
    const near = road[i];
    const far = road[i + 1];
    if (near.y < horizon - 5 || far.y > height + 40) continue;

    ctx.fillStyle = Math.floor(i / 3) % 2 ? "#e8e8e8" : "#df2634";
    ctx.beginPath();
    ctx.moveTo(near.kerbLeft, near.y);
    ctx.lineTo(far.kerbLeft, far.y);
    ctx.lineTo(far.left, far.y);
    ctx.lineTo(near.left, near.y);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(near.right, near.y);
    ctx.lineTo(far.right, far.y);
    ctx.lineTo(far.kerbRight, far.y);
    ctx.lineTo(near.kerbRight, near.y);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = i % 2 ? "#34383c" : "#303439";
    ctx.beginPath();
    ctx.moveTo(near.left, near.y);
    ctx.lineTo(far.left, far.y);
    ctx.lineTo(far.right, far.y);
    ctx.lineTo(near.right, near.y);
    ctx.closePath();
    ctx.fill();

    if (Math.floor(i / 5) % 2 === 0) {
      ctx.strokeStyle = "rgba(245,245,238,.82)";
      ctx.lineWidth = Math.max(1, near.scale * 1.2);
      ctx.beginPath();
      ctx.moveTo(near.x, near.y);
      ctx.lineTo(far.x, far.y);
      ctx.stroke();
    }

    if (i % 9 === 0) {
      for (const edge of [-1, 1]) {
        const x = near.x + edge * 105 * near.scale;
        const boardHeight = 24 * near.scale;
        ctx.fillStyle = "#e8e8e3";
        ctx.fillRect(x - 18 * near.scale, near.y - boardHeight, 36 * near.scale, boardHeight);
        ctx.fillStyle = "#d4212e";
        ctx.fillRect(x - 18 * near.scale, near.y - boardHeight, 36 * near.scale, 5 * near.scale);
      }
    }
  }

  const rivals = raceMode === "multiplayer"
    ? multiplayerCars
      .filter((entry) => entry.id !== playerId)
      .map((entry) => ({ progress: entry.car.progress, x: entry.car.x, y: entry.car.y, color: "#47a8e8" }))
    : ai.map((car) => {
      const point = pointAtProgress(car.progress, car.offset);
      return { progress: car.progress, x: point.x, y: point.y, color: car.color };
    });

  rivals
    .map((car) => ({ ...car, distance: (car.progress - player.progress + 1) % 1 }))
    .filter((car) => car.distance > 0.003 && car.distance < 0.27)
    .sort((a, b) => b.distance - a.distance)
    .forEach((car) => {
      const dx = car.x - player.x;
      const dy = car.y - player.y;
      const side = dx * cameraRightX + dy * cameraRightY;
      const depth = nearDepth + car.distance / 0.27 * nearDepth * 26;
      const scale = focalLength / depth;
      const x = width / 2 + side * scale;
      const y = horizon + focalLength * cameraHeight / depth;
      if (y < horizon || y > height * 0.78) return;
      drawRearCar(x, y, scale, car.color);
    });
}

function drawCockpit() {
  const width = canvas.width;
  const height = canvas.height;
  const horizon = drawCockpitBackground();
  drawPerspectiveRoad(horizon);

  ctx.fillStyle = "#101318";
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, height * 0.77);
  ctx.lineTo(width * 0.23, height * 0.69);
  ctx.lineTo(width * 0.31, height * 0.72);
  ctx.lineTo(width * 0.37, height);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(width, height);
  ctx.lineTo(width, height * 0.77);
  ctx.lineTo(width * 0.77, height * 0.69);
  ctx.lineTo(width * 0.69, height * 0.72);
  ctx.lineTo(width * 0.63, height);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#20252b";
  ctx.beginPath();
  ctx.moveTo(width * 0.38, height);
  ctx.lineTo(width * 0.43, height * 0.68);
  ctx.lineTo(width * 0.47, height * 0.64);
  ctx.lineTo(width * 0.53, height * 0.64);
  ctx.lineTo(width * 0.57, height * 0.68);
  ctx.lineTo(width * 0.62, height);
  ctx.closePath();
  ctx.fill();

  const nose = ctx.createLinearGradient(width * 0.4, 0, width * 0.6, 0);
  nose.addColorStop(0, "#9f101f");
  nose.addColorStop(0.5, "#f02a3b");
  nose.addColorStop(1, "#9f101f");
  ctx.fillStyle = nose;
  ctx.beginPath();
  ctx.moveTo(width * 0.43, height);
  ctx.lineTo(width * 0.47, height * 0.68);
  ctx.lineTo(width * 0.49, height * 0.64);
  ctx.lineTo(width * 0.51, height * 0.64);
  ctx.lineTo(width * 0.53, height * 0.68);
  ctx.lineTo(width * 0.57, height);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.55)";
  ctx.fillRect(width * 0.495, height * 0.7, width * 0.01, height * 0.22);

  const steering = (keys.ArrowRight || keys.KeyD || keys.TouchRight ? 1 : 0)
    - (keys.ArrowLeft || keys.KeyA || keys.TouchLeft ? 1 : 0);

  // Cockpit tub and driver seat: these elements sit behind the wheel and
  // establish a seated, in-car view instead of a nose-only camera.
  ctx.fillStyle = "#171a1d";
  ctx.beginPath();
  ctx.moveTo(width * 0.29, height);
  ctx.lineTo(width * 0.34, height * 0.70);
  ctx.quadraticCurveTo(width * 0.5, height * 0.62, width * 0.66, height * 0.70);
  ctx.lineTo(width * 0.71, height);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#24282d";
  ctx.beginPath();
  ctx.moveTo(width * 0.37, height);
  ctx.lineTo(width * 0.40, height * 0.73);
  ctx.quadraticCurveTo(width * 0.5, height * 0.67, width * 0.60, height * 0.73);
  ctx.lineTo(width * 0.63, height);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#b71525";
  ctx.beginPath();
  ctx.moveTo(width * 0.22, height);
  ctx.lineTo(width * 0.29, height * 0.72);
  ctx.quadraticCurveTo(width * 0.34, height * 0.70, width * 0.38, height * 0.76);
  ctx.lineTo(width * 0.36, height);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(width * 0.78, height);
  ctx.lineTo(width * 0.71, height * 0.72);
  ctx.quadraticCurveTo(width * 0.66, height * 0.70, width * 0.62, height * 0.76);
  ctx.lineTo(width * 0.64, height);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#101315";
  ctx.fillRect(width * 0.395, height * 0.71, width * 0.21, height * 0.07);
  ctx.strokeStyle = "#d7dde0";
  ctx.lineWidth = Math.max(2, width * 0.008);
  ctx.beginPath();
  ctx.moveTo(width * 0.42, height * 0.72);
  ctx.lineTo(width * 0.50, height * 0.76);
  ctx.lineTo(width * 0.58, height * 0.72);
  ctx.moveTo(width * 0.50, height * 0.76);
  ctx.lineTo(width * 0.50, height * 0.82);
  ctx.stroke();

  ctx.strokeStyle = "#080a0d";
  ctx.lineWidth = Math.max(5, width * 0.025);
  ctx.beginPath();
  ctx.moveTo(width * 0.12, height * 0.13);
  ctx.quadraticCurveTo(width * 0.5, height * 0.015, width * 0.88, height * 0.13);
  ctx.stroke();
  ctx.strokeStyle = "#454c54";
  ctx.lineWidth = Math.max(1, width * 0.007);
  ctx.beginPath();
  ctx.moveTo(width * 0.13, height * 0.125);
  ctx.quadraticCurveTo(width * 0.5, height * 0.03, width * 0.87, height * 0.125);
  ctx.stroke();
  ctx.strokeStyle = "#111419";
  ctx.lineWidth = Math.max(7, width * 0.035);
  ctx.beginPath();
  ctx.moveTo(width * 0.12, height * 0.13);
  ctx.lineTo(width * 0.22, height * 0.43);
  ctx.moveTo(width * 0.88, height * 0.13);
  ctx.lineTo(width * 0.78, height * 0.43);
  ctx.stroke();

  ctx.fillStyle = "#13171c";
  ctx.beginPath();
  ctx.moveTo(width * 0.485, height * 0.045);
  ctx.lineTo(width * 0.515, height * 0.045);
  ctx.lineTo(width * 0.521, height * 0.47);
  ctx.lineTo(width * 0.5, height * 0.52);
  ctx.lineTo(width * 0.479, height * 0.47);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#3e454d";
  ctx.fillRect(width * 0.491, height * 0.05, width * 0.018, height * 0.39);

  const wheelX = width * 0.5;
  const wheelY = height * 0.81;
  const wheelWidth = width * 0.42;
  const wheelHeight = height * 0.135;
  ctx.save();
  ctx.translate(wheelX, wheelY);
  ctx.rotate(steering * 0.16);
  ctx.fillStyle = "#080a0d";
  ctx.beginPath();
  ctx.moveTo(-wheelWidth * 0.5, -wheelHeight * 0.15);
  ctx.lineTo(-wheelWidth * 0.38, -wheelHeight * 0.5);
  ctx.lineTo(wheelWidth * 0.38, -wheelHeight * 0.5);
  ctx.lineTo(wheelWidth * 0.5, -wheelHeight * 0.15);
  ctx.lineTo(wheelWidth * 0.44, wheelHeight * 0.45);
  ctx.lineTo(wheelWidth * 0.26, wheelHeight * 0.5);
  ctx.lineTo(-wheelWidth * 0.26, wheelHeight * 0.5);
  ctx.lineTo(-wheelWidth * 0.44, wheelHeight * 0.45);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#262b31";
  ctx.fillRect(-wheelWidth * 0.34, -wheelHeight * 0.34, wheelWidth * 0.68, wheelHeight * 0.5);
  ctx.fillStyle = "#64d38b";
  ctx.fillRect(-wheelWidth * 0.18, -wheelHeight * 0.29, wheelWidth * 0.36, wheelHeight * 0.22);
  ctx.fillStyle = "#111519";
  ctx.font = `bold ${Math.max(9, width * 0.035)}px monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${Math.min(8, Math.max(1, Math.ceil(player.speed / 38)))}`, 0, -wheelHeight * 0.18);

  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? "#e52b36" : "#2684c7";
    ctx.beginPath();
    ctx.arc(side * wheelWidth * 0.27, wheelHeight * 0.22, Math.max(3, width * 0.018), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e9c34b";
    ctx.beginPath();
    ctx.arc(side * wheelWidth * 0.38, -wheelHeight * 0.12, Math.max(2, width * 0.012), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#e21b2d";
  ctx.fillRect(-wheelWidth * 0.1, wheelHeight * 0.3, wheelWidth * 0.2, wheelHeight * 0.12);
  ctx.restore();

  ctx.save();
  ctx.translate(wheelX, wheelY);
  ctx.rotate(steering * 0.16);
  ctx.fillStyle = "#e21b2d";
  ctx.strokeStyle = "#7d101a";
  ctx.lineWidth = Math.max(2, width * 0.012);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * wheelWidth * 0.46, wheelHeight * 0.38);
    ctx.quadraticCurveTo(
      side * wheelWidth * 0.47,
      wheelHeight * 0.10,
      side * wheelWidth * 0.32,
      -wheelHeight * 0.14
    );
    ctx.lineTo(side * wheelWidth * 0.23, -wheelHeight * 0.05);
    ctx.quadraticCurveTo(
      side * wheelWidth * 0.38,
      wheelHeight * 0.24,
      side * wheelWidth * 0.36,
      wheelHeight * 0.46
    );
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  ctx.strokeStyle = "#101317";
  ctx.lineWidth = Math.max(5, width * 0.02);
  ctx.beginPath();
  ctx.moveTo(width * 0.14, height);
  ctx.quadraticCurveTo(width * 0.21, height * 0.76, width * 0.34, height * 0.79);
  ctx.moveTo(width * 0.86, height);
  ctx.quadraticCurveTo(width * 0.79, height * 0.76, width * 0.66, height * 0.79);
  ctx.stroke();
}

function draw() {
  drawCockpit();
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
  } else if (raceMode === "multiplayer" && roomPhase === "countdown") {
    const remaining = roomStartAt - Date.now();
    if (remaining > 3000) $("countdown").textContent = "3";
    else if (remaining > 2000) $("countdown").textContent = "2";
    else if (remaining > 1000) $("countdown").textContent = "1";
    else if (remaining > 0) $("countdown").textContent = "GO";
    else $("countdown").textContent = "";
  } else if (raceMode === "multiplayer" && roomPhase === "racing") {
    $("countdown").textContent = "";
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
  const on = (e) => {
    e.preventDefault();
    keys[key] = true;
    el.classList.add("is-pressed");
    if (e.isTrusted && el.setPointerCapture) el.setPointerCapture(e.pointerId);
  };
  const off = (e) => {
    e.preventDefault();
    keys[key] = false;
    el.classList.remove("is-pressed");
    if (e.pointerId !== undefined && el.hasPointerCapture?.(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
  };
  el.addEventListener("pointerdown", on);
  el.addEventListener("pointerup", off);
  el.addEventListener("pointercancel", off);
  el.addEventListener("lostpointercapture", off);
  window.addEventListener("blur", () => {
    keys[key] = false;
    el.classList.remove("is-pressed");
  });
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
  player.x = local.car.x;
  player.y = local.car.y;
  player.angle = local.car.angle;
  player.speed = local.car.speed;
  player.progress = local.car.progress;
  player.laps = local.car.laps || 0;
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
resizeCanvas();
window.addEventListener("resize", resizeCanvas);
requestAnimationFrame(loop);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/service-worker.js").catch((error) => {
    console.error("Service worker registration failed:", error);
  });
}
