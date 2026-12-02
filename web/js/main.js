/**
 * Pitch or Die – game controller
 *
 * Mode detection (runs at boot):
 *   - If window.__SONIC_MODE === "mock" or the page is served from a plain
 *     file:// or static S3/CloudFront origin with no /health endpoint,
 *     the scripted mock investor runs.
 *   - Otherwise the SonicInvestor (Socket.IO + Nova 2.5 Sonic) runs.
 *
 * The two adapters share the same event contract so this file never changes.
 */
import { ROUND_SECONDS, CRISIS_AT_SECONDS, STARTUPS } from "./data.js";
import { drawInvestor } from "./sprite.js";
import { sfx } from "./sound.js";
import { mockInvestor } from "./investor-mock.js";
import { SonicInvestor } from "./investor-sonic.js";

// ---------- adapter selection ----------
let investor      = null;   // set in startRound after mode is confirmed
let sonicInstance = null;   // kept alive for the duration of a round
let useSonic      = false;

async function detectMode() {
  if (window.__SONIC_MODE === "mock") { useSonic = false; return; }
  try {
    const r = await fetch("/health", { method: "GET", signal: AbortSignal.timeout(1500) });
    useSonic = r.ok;
  } catch (_) {
    useSonic = false;
  }
  updateModeBadge();
}

function updateModeBadge() {
  el.modeBadge.hidden  =  useSonic;
  el.liveBadge.hidden  = !useSonic;
}

// ---------- DOM refs ----------
const $ = (id) => document.getElementById(id);
const el = {
  name: $("startup-name"), tagline: $("startup-tagline"), timer: $("timer"),
  offer: $("offer"), equity: $("equity"), meter: $("meter"), reason: $("interest-reason"),
  caption: $("caption"), log: $("tool-log"), avatarPanel: $("avatar-panel"), canvas: $("avatar"),
  form: $("pitch-form"), input: $("pitch-input"), send: $("pitch-send"),
  newBtn: $("new-btn"), muteBtn: $("mute-btn"), crisisBtn: $("crisis-btn"),
  speakBtn: $("speak-btn"),
  crisis: $("crisis"), crisisText: $("crisis-text"), flash: $("flash"),
  overlay: $("overlay"), oTitle: $("overlay-title"), oSub: $("overlay-sub"),
  oRules: $("overlay-rules"), startBtn: $("start-btn"),
  modeBadge: $("mode-badge"), liveBadge: $("live-badge"),
};

const g = el.canvas.getContext("2d");

// ---------- state ----------
const state = {
  phase: "title",
  startup: null, startupIndex: -1,
  left: ROUND_SECONDS, interest: 30, offer: 0, equity: null,
  crisisActive: false, crisisDone: false,
  timerId: null, talkId: null, typeId: null,
  shownOffer: 0, mood: "idle", talking: false,
};

// ---------- avatar ----------
function renderAvatar() {
  const mouthByMood = { idle: "closed", happy: "smile", angry: "frown" };
  const mouth = state.talking
    ? (Math.random() > 0.4 ? "open" : "closed")
    : mouthByMood[state.mood] ?? "closed";
  drawInvestor(g, { mouth, mood: state.mood });
  el.avatarPanel.classList.toggle("is-talking", state.talking);
  el.avatarPanel.classList.toggle("is-angry",   state.mood === "angry");
  el.avatarPanel.classList.toggle("is-happy",   state.mood === "happy");
}

function say(text, mood = "idle") {
  clearInterval(state.typeId); clearInterval(state.talkId);
  state.mood = mood; state.talking = true;
  el.caption.textContent = "";
  let i = 0;
  state.typeId = setInterval(() => {
    el.caption.textContent = text.slice(0, ++i);
    if (i % 2 === 0) sfx.blip();
    if (i >= text.length) {
      clearInterval(state.typeId); clearInterval(state.talkId);
      state.talking = false; renderAvatar();
    }
  }, 32);
  state.talkId = setInterval(renderAvatar, 110);
  renderAvatar();
}

// ---------- tool handler (same for mock and Sonic) ----------
function renderMeter() {
  const on = Math.round(state.interest / 10);
  el.meter.innerHTML = "";
  for (let i = 0; i < 10; i++) {
    const b = document.createElement("div");
    b.className = "meter__block " + (i < 4 ? "cold" : i < 7 ? "warm" : "hot") + (i < on ? " on" : "");
    el.meter.appendChild(b);
  }
  el.meter.setAttribute("aria-valuenow", String(state.interest));
}

const fmt = (n) => "$" + n.toLocaleString("en-US");

function animateOffer() {
  const step = Math.max(2500, Math.abs(state.offer - state.shownOffer) / 12);
  const tick = () => {
    if (state.shownOffer === state.offer) { el.offer.classList.remove("is-up", "is-down"); return; }
    const dir = Math.sign(state.offer - state.shownOffer);
    state.shownOffer += dir * Math.min(step, Math.abs(state.offer - state.shownOffer));
    el.offer.textContent = fmt(Math.round(state.shownOffer));
    requestAnimationFrame(tick);
  };
  tick();
}

function logTool(name, args) {
  const li = document.createElement("li");
  li.innerHTML = `<b>${name}</b>(${Object.values(args).map((v) => JSON.stringify(v)).join(", ")})`;
  el.log.appendChild(li);
  while (el.log.children.length > 5) el.log.removeChild(el.log.firstChild);
}

function applyTool(name, args) {
  logTool(name, args);
  if (name === "update_investor_interest") {
    state.interest = Math.max(0, Math.min(100, args.score));
    el.reason.textContent = String(args.reason).toUpperCase();
    renderMeter();
  } else if (name === "make_offer") {
    const prev = state.offer;
    state.offer  = args.investment;
    state.equity = args.equity;
    el.equity.textContent = `EQUITY: ${args.equity}%`;
    el.offer.classList.toggle("is-up",   args.investment > prev);
    el.offer.classList.toggle("is-down", args.investment < prev);
    (args.investment > prev ? sfx.coin : sfx.drop)();
    animateOffer();
  } else if (name === "close_deal") {
    endRound(args.accepted);
  }
}

/** Used by the mock adapter */
function applyResult({ line, mood, tools }) {
  say(line, mood);
  tools.forEach((t) => applyTool(t.name, t.args));
}

// ---------- Sonic event wiring ----------
function wireSonic(sonic) {
  sonic.addEventListener("transcript", (e) => {
    say(e.detail.text, state.mood);
  });
  sonic.addEventListener("tool_call", (e) => {
    applyTool(e.detail.name, e.detail.args);
  });
  sonic.addEventListener("audio_start", () => {
    state.talking = true; renderAvatar();
    el.speakBtn.disabled = true; // can't interrupt while investor speaks
  });
  sonic.addEventListener("audio_end", () => {
    state.talking = false; renderAvatar();
    if (state.phase === "playing") el.speakBtn.disabled = false;
  });
  sonic.addEventListener("error", (e) => {
    console.error("Sonic error:", e.detail.message);
    say("Connection issue. Switching to demo mode.", "angry");
    sonicInstance = null;
    investor = mockInvestor;
    updateModeBadge();
    el.speakBtn.disabled = true;
  });
  sonic.addEventListener("ended", () => {
    if (state.phase === "playing") endRound(state.interest >= 55);
  });
}

// ---------- startup ----------
function setStartup(i) {
  state.startupIndex = i;
  state.startup = STARTUPS[i];
  el.name.textContent    = state.startup.name.toUpperCase();
  el.tagline.textContent = state.startup.tagline;
}

function newStartup() {
  if (state.phase === "playing") return;
  setStartup((state.startupIndex + 1 + Math.floor(Math.random() * (STARTUPS.length - 1))) % STARTUPS.length);
  sfx.coin();
}

// ---------- timer ----------
function renderTimer() {
  const s = Math.max(0, Math.ceil(state.left));
  el.timer.textContent = `00:${String(s).padStart(2, "0")}`;
  el.timer.classList.toggle("is-warning", s <= 20 && s > 10);
  el.timer.classList.toggle("is-danger",  s <= 10);
}

// ---------- round ----------
async function startRound() {
  sfx.unlock(); sfx.start();
  if (state.startupIndex < 0) setStartup(Math.floor(Math.random() * STARTUPS.length));

  Object.assign(state, {
    phase: "playing", left: ROUND_SECONDS,
    interest: 30, offer: 0, shownOffer: 0, equity: null,
    crisisActive: false, crisisDone: false,
  });

  el.overlay.hidden = true; el.crisis.hidden = true; el.log.innerHTML = "";
  el.offer.textContent = "$0"; el.equity.textContent = "EQUITY: --";
  el.input.disabled = el.send.disabled = el.crisisBtn.disabled = false;
  if (useSonic) el.speakBtn.disabled = false;
  el.newBtn.disabled = true;
  renderTimer(); renderMeter();

  if (useSonic) {
    // ---- live Nova 2.5 Sonic path ----
    sonicInstance = new SonicInvestor();
    sonicInstance.setMuted(sfx.isMuted());
    wireSonic(sonicInstance);
    // start() opens the socket, starts the Bedrock session, starts the mic
    await sonicInstance.start(state.startup);
    say("Session open. Speak your pitch.", "idle");
    // Sonic handles all responses via events; no manual opener call needed
  } else {
    // ---- mock path ----
    investor = mockInvestor;
    applyResult(investor.opener());
  }

  el.input.focus();
  clearInterval(state.timerId);
  let last = performance.now();
  state.timerId = setInterval(() => {
    const now = performance.now();
    const prev = Math.ceil(state.left);
    state.left -= (now - last) / 1000; last = now;
    renderTimer();
    if (Math.ceil(state.left) !== prev && state.left <= 10 && state.left > 0) sfx.tick();
    if (!state.crisisDone && state.left <= ROUND_SECONDS - CRISIS_AT_SECONDS) triggerCrisis();
    if (state.left <= 0) {
      clearInterval(state.timerId);
      if (useSonic && sonicInstance) {
        // inject a closing prompt so the model delivers a final verdict
        sonicInstance.sendText("The time is up. Make your final decision.");
      } else {
        applyResult(investor.decide({ interest: state.interest, crisisActive: state.crisisActive, left: 0 }));
      }
    }
  }, 100);
}

function triggerCrisis() {
  if (state.phase !== "playing" || state.crisisDone) return;
  state.crisisDone = state.crisisActive = true;
  el.crisisBtn.disabled = true;

  el.crisisText.textContent = state.startup.crisis;
  el.crisis.hidden = false;
  el.flash.classList.remove("go"); void el.flash.offsetWidth; el.flash.classList.add("go");
  sfx.siren();

  if (useSonic && sonicInstance) {
    // inject the crisis as a text turn so the model reacts in voice
    sonicInstance.sendText(
      `BREAKING NEWS: ${state.startup.crisis} React as the investor hearing this news. Update your offer.`
    );
  } else {
    applyResult(investor.crisis({ interest: state.interest, crisisActive: true, left: state.left }));
  }

  setTimeout(() => { el.crisis.hidden = true; }, 6000);
}

function endRound(accepted) {
  if (state.phase !== "playing") return;
  state.phase = "over";
  clearInterval(state.timerId);

  if (sonicInstance) { sonicInstance.stop(); sonicInstance = null; }

  el.input.disabled = el.send.disabled = el.crisisBtn.disabled = el.speakBtn.disabled = true;
  el.newBtn.disabled = false;

  setTimeout(() => {
    el.crisis.hidden = true;
    el.oTitle.className  = "overlay__title " + (accepted ? "win" : "lose");
    el.oTitle.textContent = accepted ? "DEAL!" : "GAME OVER";
    el.oSub.textContent   = accepted
      ? `${fmt(state.offer)} for ${state.equity ?? "?"}% of ${state.startup.name}.`
      : "No deal. Press start to try again.";
    el.oRules.hidden = true;
    el.startBtn.textContent = accepted ? "PLAY AGAIN" : "TRY AGAIN";
    el.overlay.hidden = false; el.startBtn.focus();
    accepted ? (sfx.win(), confetti()) : sfx.lose();
  }, 2200);
}

function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#ff9900", "#39ff88", "#35c8ff", "#ff4fd8", "#ffd400"];
  for (let i = 0; i < 70; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 2 + Math.random() * 2.5 + "s";
    c.style.animationDelay    = Math.random() * 0.8 + "s";
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 6000);
  }
}

// ---------- input events ----------
el.startBtn.addEventListener("click", startRound);
el.newBtn.addEventListener("click", newStartup);
el.crisisBtn.addEventListener("click", triggerCrisis);

// Push-to-talk: mousedown/touchstart = start speaking, mouseup/touchend = stop
function beginSpeak() {
  if (state.phase !== "playing") return;
  if (useSonic && sonicInstance) {
    el.speakBtn.classList.add("is-active");
    el.speakBtn.textContent = "SPEAKING... [SPACE]";
    sonicInstance.startSpeaking().catch(() => {});
  }
}
function endSpeak() {
  if (useSonic && sonicInstance) {
    el.speakBtn.classList.remove("is-active");
    el.speakBtn.textContent = "HOLD TO SPEAK [SPACE]";
    sonicInstance.stopSpeaking();
  }
}
el.speakBtn.addEventListener("mousedown",   beginSpeak);
el.speakBtn.addEventListener("touchstart",  (e) => { e.preventDefault(); beginSpeak(); }, { passive: false });
el.speakBtn.addEventListener("mouseup",     endSpeak);
el.speakBtn.addEventListener("mouseleave",  endSpeak);
el.speakBtn.addEventListener("touchend",    endSpeak);

el.muteBtn.addEventListener("click", () => {
  sfx.setMuted(!sfx.isMuted());
  el.muteBtn.textContent = `SOUND: ${sfx.isMuted() ? "OFF" : "ON"} [M]`;
  el.muteBtn.setAttribute("aria-pressed", String(sfx.isMuted()));
  if (sonicInstance) sonicInstance.setMuted(sfx.isMuted());
});

el.form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (state.phase !== "playing") return;
  const text = el.input.value.trim(); if (!text) return;
  el.input.value = "";
  sfx.send();
  if (useSonic && sonicInstance) {
    sonicInstance.sendText(text);
  } else {
    applyResult(investor.respond(text, { interest: state.interest, crisisActive: state.crisisActive, left: state.left }));
  }
});

document.addEventListener("keydown", (e) => {
  if (e.target === el.input) return;
  const k = e.key.toLowerCase();
  if (k === "m") el.muteBtn.click();
  else if (k === "c") triggerCrisis();
  else if (k === "n") newStartup();
  else if (k === " " && !e.repeat) { e.preventDefault(); beginSpeak(); }
});
document.addEventListener("keyup", (e) => {
  if (e.key === " ") endSpeak();
});
// ---------- boot ----------
renderMeter(); renderTimer(); renderAvatar();
detectMode().then(() => el.startBtn.focus());
