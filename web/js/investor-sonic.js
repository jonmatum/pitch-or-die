/**
 * investor-sonic.js
 *
 * Live investor adapter: Socket.IO → server → Amazon Nova 2.5 Sonic.
 *
 * Push-to-talk model:
 *   startSpeaking()  — stream mic PCM to the server
 *   stopSpeaking()   — stop streaming, signal the server to end the turn
 *
 * Also supports sendText(text) for the typed pitch box fallback.
 *
 * Events (extends EventTarget):
 *   ready                      session open
 *   transcript { role, text }  caption text ("assistant") or speech recognition ("user")
 *   tool_call  { name, args }  model fired a tool
 *   audio_start                investor playback began
 *   audio_end                  investor playback finished
 *   ended                      session closed
 *   error      { message }
 */

const SOCKET_URL    = window.location.origin;
const IN_RATE       = 16_000;   // Nova Sonic input: 16 kHz
const OUT_RATE      = 24_000;   // Nova Sonic output: 24 kHz
const CHUNK_MS      = 100;      // send audio every 100 ms
const CHUNK_SAMPLES = Math.floor(IN_RATE * CHUNK_MS / 1000);

/**
 * Load the Socket.IO client from the backend itself, so its version always matches the
 * server. The minified ESM build on cdn.socket.io mangles the binary placeholder key,
 * which silently breaks every binary message (mic audio out, investor audio in).
 */
function loadSocketIo() {
  if (window.io) return Promise.resolve(window.io);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${SOCKET_URL}/socket.io/socket.io.js`;
    script.onload  = () => (window.io ? resolve(window.io) : reject(new Error("socket.io client missing")));
    script.onerror = () => reject(new Error("could not load the socket.io client"));
    document.head.appendChild(script);
  });
}

export class SonicInvestor extends EventTarget {
  constructor() {
    super();
    this._socket     = null;
    this._micCtx     = null;
    this._micStream  = null;
    this._processor  = null;
    this._playCtx    = null;
    this._nextTime   = 0;
    this._sources    = new Set();
    this._pcmBuffer  = [];
    this._pcmSamples = 0;
    this._speaking   = false;
    this._muted      = false;
    this._stopped    = false;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(startup) {
    // Create audio contexts synchronously so they stay inside the click gesture
    // (autoplay policy); the CDN import below is async.
    this._playCtx = new AudioContext({ sampleRate: OUT_RATE });
    this._playCtx.resume().catch(() => {});

    const io = await loadSocketIo();
    this._socket = io(SOCKET_URL, { transports: ["websocket"] });

    this._socket.on("session_ready", ()        => this._emit("ready"));
    this._socket.on("session_ended", ()        => { this._stopMic(); this._emit("ended"); });
    this._socket.on("error",         (data)    => this._emit("error", { message: data?.message ?? "unknown error" }));
    this._socket.on("connect_error", (err)     => this._emit("error", { message: err.message }));
    this._socket.on("transcript",    (data)    => this._emit("transcript", data));
    this._socket.on("tool_call",     (data)    => this._emit("tool_call", data));
    this._socket.on("audio_output",  (chunk)   => this._enqueueAudio(chunk));
    this._socket.on("interrupted",   ()        => this._flushPlayback());

    this._socket.emit("start_session", { startup: { name: startup.name, tagline: startup.tagline } });
  }

  /**
   * End the session. With `afterSpeech`, let the investor finish the line he is
   * delivering (up to maxWaitMs) before the socket closes.
   */
  async stop({ afterSpeech = false, maxWaitMs = 8000 } = {}) {
    if (this._stopped) return;
    this._stopped = true;
    this._speaking = false;
    this._stopMic();
    if (afterSpeech) await this._waitForSpeech(maxWaitMs);
    this._socket?.emit("end_session");
    this._socket?.disconnect();
    this._socket = null;
    this._flushPlayback();
    this._micCtx?.close().catch(() => {});
    this._playCtx?.close().catch(() => {});
    this._micCtx = this._playCtx = null;
  }

  setMuted(value) {
    this._muted = value;
    if (value) this._flushPlayback();
  }

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  // -------------------------------------------------------------------------
  // Push-to-talk
  // -------------------------------------------------------------------------

  async startSpeaking() {
    if (this._speaking || this._stopped) return;
    this._speaking = true;
    try {
      await this._ensureMic();
    } catch (err) {
      this._speaking = false;
      throw err;
    }
    // Button was released while the browser was still granting the mic.
    if (!this._speaking) return;
    this._socket?.emit("start_speaking");
  }

  stopSpeaking() {
    if (!this._speaking) return;
    this._speaking = false;
    this._flushPcm();
    // Signal server to end the user turn → model will respond
    this._socket?.emit("stop_speaking");
  }

  /** Send a typed pitch as a text turn (fallback when no mic). */
  sendText(text) {
    this._socket?.emit("inject_text", { text });
  }

  // -------------------------------------------------------------------------
  // Microphone capture (kept open for the session, gated by _speaking)
  // -------------------------------------------------------------------------

  async _ensureMic() {
    if (this._processor) return;
    if (!this._micCtx) {
      try {
        this._micCtx = new AudioContext({ sampleRate: IN_RATE });
      } catch (_) {
        this._micCtx = new AudioContext();   // browser refused 16 kHz; resampled below
      }
    }
    if (this._micCtx.state === "suspended") await this._micCtx.resume();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    if (this._stopped) { stream.getTracks().forEach((t) => t.stop()); return; }

    this._micStream = stream;
    const ratio  = this._micCtx.sampleRate / IN_RATE;
    const source = this._micCtx.createMediaStreamSource(stream);
    this._processor = this._micCtx.createScriptProcessor(4096, 1, 1);
    this._processor.onaudioprocess = (e) => {
      if (!this._speaking) return;
      const f32 = e.inputBuffer.getChannelData(0);
      const n   = Math.floor(f32.length / ratio);
      const i16 = new Int16Array(n);
      for (let i = 0; i < n; i++) {
        // Average the source samples that map onto each 16 kHz sample (no-op at ratio 1).
        const from = Math.floor(i * ratio), to = Math.max(from + 1, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = from; j < to && j < f32.length; j++) sum += f32[j];
        const s = Math.max(-1, Math.min(1, sum / (to - from)));
        i16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this._pcmBuffer.push(i16);
      this._pcmSamples += i16.length;
      if (this._pcmSamples >= CHUNK_SAMPLES) this._flushPcm();
    };
    source.connect(this._processor);
    this._processor.connect(this._micCtx.destination);
  }

  _flushPcm() {
    if (this._pcmSamples === 0) return;
    const merged = new Int16Array(this._pcmSamples);
    let offset = 0;
    for (const c of this._pcmBuffer) { merged.set(c, offset); offset += c.length; }
    this._pcmBuffer  = [];
    this._pcmSamples = 0;
    this._socket?.emit("audio_input", merged.buffer);
  }

  _stopMic() {
    this._processor?.disconnect();
    this._micStream?.getTracks().forEach((t) => t.stop());
    this._processor = null;
    this._micStream = null;
    this._pcmBuffer = [];
    this._pcmSamples = 0;
  }

  // -------------------------------------------------------------------------
  // Audio playback (24 kHz PCM from Nova Sonic), scheduled back to back so
  // chunk boundaries do not click or leave gaps.
  // -------------------------------------------------------------------------

  _enqueueAudio(chunk) {
    if (this._muted || !this._playCtx) return;
    const bytes = chunk instanceof ArrayBuffer ? chunk
      : ArrayBuffer.isView(chunk) ? chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength)
      : null;
    if (!bytes || bytes.byteLength < 2) return;

    const i16 = new Int16Array(bytes, 0, Math.floor(bytes.byteLength / 2));
    const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 0x8000;

    const ctx    = this._playCtx;
    const buffer = ctx.createBuffer(1, f32.length, OUT_RATE);
    buffer.getChannelData(0).set(f32);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    if (this._sources.size === 0) this._emit("audio_start");
    // Small lead on the first chunk absorbs network jitter.
    this._nextTime = Math.max(this._nextTime, ctx.currentTime + 0.05);
    source.start(this._nextTime);
    this._nextTime += buffer.duration;

    this._sources.add(source);
    source.onended = () => {
      this._sources.delete(source);
      if (this._sources.size === 0) this._emit("audio_end");
    };
  }

  /** Barge-in or mute: drop everything queued. */
  _flushPlayback() {
    for (const s of [...this._sources]) { try { s.stop(); } catch (_) {} }
    this._nextTime = 0;
  }

  /** Resolves once playback is idle, or after maxWaitMs. Gives a closing line time to start first. */
  _waitForSpeech(maxWaitMs) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(cap); clearTimeout(grace); this.removeEventListener("audio_end", onEnd); resolve(); };
      const onEnd = () => done();
      const cap = setTimeout(done, maxWaitMs);
      // If nothing is playing, allow a short grace period for the final line to begin.
      const grace = setTimeout(() => { if (this._sources.size === 0) done(); }, 2500);
      this.addEventListener("audio_end", onEnd);
    });
  }
}
