/** 8-bit sound effects generated with the Web Audio API. No audio files, no licensing. */

let ctx = null;
let muted = false;

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

/** Play one tone. `to` slides the pitch; `at` delays the start in seconds. */
function tone({ freq, to = freq, dur = 0.1, type = "square", vol = 0.06, at = 0 }) {
  const a = audio();
  if (!a || muted) return;
  const t = a.currentTime + at;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.linearRampToValueAtTime(to, t + dur);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + dur);
}

export const sfx = {
  setMuted(value) { muted = value; },
  isMuted() { return muted; },
  unlock() { audio(); },
  start() { [440, 660, 880, 1320].forEach((f, i) => tone({ freq: f, dur: 0.1, at: i * 0.09 })); },
  tick() { tone({ freq: 1000, dur: 0.04, type: "square", vol: 0.05 }); },
  coin() { tone({ freq: 988, dur: 0.07 }); tone({ freq: 1319, dur: 0.18, at: 0.07 }); },
  drop() { tone({ freq: 400, to: 160, dur: 0.2, type: "sawtooth" }); },
  blip() { tone({ freq: 220 + Math.random() * 60, dur: 0.04, type: "triangle", vol: 0.04 }); },
  send() { tone({ freq: 660, to: 990, dur: 0.1 }); },
  siren() {
    for (let i = 0; i < 4; i++) {
      tone({ freq: 500, to: 900, dur: 0.25, type: "sawtooth", vol: 0.07, at: i * 0.5 });
      tone({ freq: 900, to: 500, dur: 0.25, type: "sawtooth", vol: 0.07, at: i * 0.5 + 0.25 });
    }
  },
  win() {
    [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone({ freq: f, dur: 0.14, at: i * 0.12 }));
  },
  lose() {
    [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, dur: 0.28, type: "sawtooth", at: i * 0.25 }));
  },
};
