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
  useSonic = false;
  if (window.__SONIC_MODE !== "mock") {
    try {
      const r = await fetch("/health", { method: "GET", signal: AbortSignal.timeout(1500) });
      // A static host may answer every path with index.html, so check the payload too.
      const body = r.ok ? await r.json() : null;
      useSonic = body?.status === "ok";
    } catch (_) {
      useSonic = false;
    }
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

let offerAnim = 0;
function animateOffer() {
  const run = ++offerAnim;   // a newer offer cancels the running animation
  const step = Math.max(2500, Math.abs(state.offer - state.shownOffer) / 12);
  const tick = () => {
    if (run !== offerAnim) return;
    const diff = state.offer - state.shownOffer;
    if (Math.abs(diff) <= step) {
      state.shownOffer = state.offer;
      el.offer.textContent = fmt(Math.round(state.offer));
      el.offer.classList.remove("is-up", "is-down");
      return;
    }
    state.shownOffer += Math.sign(diff) * step;
    el.offer.textContent = fmt(Math.round(state.shownOffer));
    requestAnimationFrame(tick);
  };
  tick();
}

function logTool(name, args) {
  const li = document.createElement("li");
  const b = document.createElement("b");
  b.textContent = name;
  li.append(b, `(${Object.values(args ?? {}).map((v) => JSON.stringify(v)).join(", ")})`);
  el.log.appendChild(li);
  while (el.log.children.length > 5) el.log.removeChild(el.log.firstChild);
}

function applyTool(name, rawArgs) {
  // Model output is untrusted: coerce numbers so a bad value cannot break the UI.
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  logTool(name, args);
  if (name === "update_investor_interest") {
    const score = Number(args.score);
    if (Number.isFinite(score)) state.interest = Math.max(0, Math.min(100, Math.round(score)));
    el.reason.textContent = String(args.reason ?? "").toUpperCase();
    renderMeter();
  } else if (name === "make_offer") {
    const investment = Number(args.investment);
    const equity     = Number(args.equity);
    if (!Number.isFinite(investment) || investment < 0) return;
    const prev = state.offer;
    state.offer  = Math.round(investment);
    state.equity = Number.isFinite(equity) ? equity : state.equity;
    el.equity.textContent = state.equity == null ? "EQUITY: --" : `EQUITY: ${state.equity}%`;
    el.offer.classList.toggle("is-up",   state.offer > prev);
    el.offer.classList.toggle("is-down", state.offer < prev);
    (state.offer > prev ? sfx.coin : sfx.drop)();
    animateOffer();
  } else if (name === "close_deal") {
    endRound(args.accepted === true || args.accepted === "true");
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
    // Only the investor's own words go in the caption; "user" is speech recognition.
    if (e.detail.role === "assistant" && state.phase !== "title") say(e.detail.text, state.mood);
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
    sonic.stop();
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

  let live = useSonic;
  if (live) {
    // ---- live Nova 2.5 Sonic path ----
    const sonic = new SonicInvestor();
    sonic.setMuted(sfx.isMuted());
    sonicInstance = sonic;
    wireSonic(sonic);
    try {
      // start() opens the socket and the Bedrock session; the mic opens on first push-to-talk
      await sonic.start(state.startup);
      say("Session open. Hold SPACE and pitch.", "idle");
    } catch (err) {
      console.error("Sonic start failed:", err);
      sonic.stop();
      sonicInstance = null;
      live = false;
    }
  }
  if (!live) {
    // ---- mock path (also the fallback when the live session cannot start) ----
    investor = mockInvestor;
    el.speakBtn.disabled = true;
    applyResult(investor.opener());
  }

  // Keep focus off the text box in voice mode so the SPACE shortcut works.
  (sonicInstance ? el.speakBtn : el.input).focus();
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
      if (sonicInstance) {
        // inject a closing prompt so the model delivers a final verdict
        sonicInstance.sendText("The time is up. Make your final decision.");
        // If the model never calls close_deal, do not leave the player stuck at 00:00.
        setTimeout(() => endRound(state.interest >= 55), 15000);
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

  if (sonicInstance) {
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

  // Let the investor finish his closing line before the socket goes away.
  if (sonicInstance) { sonicInstance.stop({ afterSpeech: true }); sonicInstance = null; }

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
let pressing = false;
function beginSpeak() {
  if (state.phase !== "playing" || el.speakBtn.disabled || pressing) return;
  if (sonicInstance) {
    pressing = true;
    el.speakBtn.classList.add("is-active");
    el.speakBtn.textContent = "SPEAKING... [SPACE]";
    sonicInstance.startSpeaking().catch((err) => {
      console.error("Microphone error:", err);
      pressing = false;
      el.speakBtn.classList.remove("is-active");
      el.speakBtn.textContent = "HOLD TO SPEAK [SPACE]";
      say("I cannot hear you. Allow the microphone or type your pitch.", "angry");
    });
  }
}
function endSpeak() {
  if (!pressing) return;
  pressing = false;
  if (sonicInstance) {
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
  if (sonicInstance) {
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
  else if (k === " " && state.phase === "playing") { e.preventDefault(); if (!e.repeat) beginSpeak(); }
});
document.addEventListener("keyup", (e) => {
  if (e.key === " ") endSpeak();
});
// ---------- boot ----------
renderMeter(); renderTimer(); renderAvatar();
detectMode().then(() => el.startBtn.focus());
