/**
 * investor-sonic.js
 *
 * Live investor adapter: Socket.IO → server → Amazon Nova 2.5 Sonic.
 *
 * Push-to-talk model:
 *   startSpeaking()  — open mic, start streaming PCM to server
 *   stopSpeaking()   — close mic, signal server to close audio block
 *                      Nova Sonic responds after the audio block closes.
 *
 * Also supports sendText(text) for the typed pitch box fallback.
 *
 * Events (extends EventTarget):
 *   ready                   session open
 *   transcript { role, text }  caption text from model
 *   tool_call  { name, args }  model fired a tool
 *   audio_start              model began speaking
 *   audio_end                model finished speaking
 *   ended                   session closed
 *   error      { message }
 */

const SOCKET_URL   = window.location.origin;
const SAMPLE_RATE  = 16_000;   // Nova Sonic input: 16 kHz
const CHUNK_MS     = 100;      // send audio every 100 ms
const CHUNK_SAMPLES = Math.floor(SAMPLE_RATE * CHUNK_MS / 1000);

export class SonicInvestor extends EventTarget {
  constructor() {
    super();
    this._socket      = null;
    this._audioCtx    = null;
    this._micStream   = null;
    this._processor   = null;
    this._playCtx     = null;
    this._playQueue   = [];
    this._playBusy    = false;
    this._pcmBuffer   = [];
    this._pcmSamples  = 0;
    this._speaking    = false;
    this._muted       = false;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(startup) {
    const { io } = await import("https://cdn.socket.io/4.8.1/socket.io.esm.min.js");
    this._socket = io(SOCKET_URL, { transports: ["websocket"] });

    this._socket.on("session_ready",  ()        => this.dispatchEvent(new CustomEvent("ready")));
    this._socket.on("session_ended",  ()        => { this._stopMic(); this.dispatchEvent(new CustomEvent("ended")); });
    this._socket.on("error",          ({ message }) => this.dispatchEvent(new CustomEvent("error", { detail: { message } })));
    this._socket.on("transcript",     (data)    => this.dispatchEvent(new CustomEvent("transcript", { detail: data })));
    this._socket.on("tool_call",      (data)    => this.dispatchEvent(new CustomEvent("tool_call",  { detail: data })));
    this._socket.on("audio_output",   (chunk)   => this._enqueueAudio(chunk));
    this._socket.on("audio_start",    ()        => this.dispatchEvent(new CustomEvent("audio_start")));
    this._socket.on("audio_end",      ()        => this.dispatchEvent(new CustomEvent("audio_end")));

    this._socket.emit("start_session", { startup });
    await this._initAudioContext();
  }

  stop() {
    this._stopMic();
    this._socket?.emit("end_session");
    this._socket?.disconnect();
    this._socket = null;
  }

  setMuted(value) {
    this._muted = value;
  }

  // -------------------------------------------------------------------------
  // Push-to-talk
  // -------------------------------------------------------------------------

  async startSpeaking() {
    if (this._speaking) return;
    this._speaking = true;
    await this._startMic();
    this._socket?.emit("start_speaking");
  }

  stopSpeaking() {
    if (!this._speaking) return;
    this._speaking = false;
    this._stopMic();
    // Flush any remaining buffered PCM
    if (this._pcmSamples > 0) {
      const merged = new Int16Array(this._pcmSamples);
      let offset = 0;
      for (const c of this._pcmBuffer) { merged.set(c, offset); offset += c.length; }
      this._socket?.emit("audio_input", merged.buffer);
    }
    this._pcmBuffer   = [];
    this._pcmSamples  = 0;
    // Signal server to close audio block → model will respond
    this._socket?.emit("stop_speaking");
  }

  /** Send a typed pitch as a text turn (fallback when no mic). */
  sendText(text) {
    this._socket?.emit("inject_text", { text });
  }

  // -------------------------------------------------------------------------
  // Microphone capture
  // -------------------------------------------------------------------------

  async _initAudioContext() {
    // Pre-create AudioContext so it's ready when the user clicks speak
    if (!this._audioCtx) {
      this._audioCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
    }
    if (this._audioCtx.state === "suspended") await this._audioCtx.resume();
  }

  async _startMic() {
    if (!this._audioCtx) await this._initAudioContext();
    this._micStream = await navigator.mediaDevices.getUserMedia({
      audio: { sampleRate: SAMPLE_RATE, channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const source = this._audioCtx.createMediaStreamSource(this._micStream);
    this._processor = this._audioCtx.createScriptProcessor(4096, 1, 1);
    this._processor.onaudioprocess = (e) => {
      if (!this._speaking) return;
      const f32 = e.inputBuffer.getChannelData(0);
      const i16 = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        const s = Math.max(-1, Math.min(1, f32[i]));
        i16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this._pcmBuffer.push(i16);
      this._pcmSamples += i16.length;
      if (this._pcmSamples >= CHUNK_SAMPLES) {
        const merged = new Int16Array(this._pcmSamples);
        let offset = 0;
        for (const c of this._pcmBuffer) { merged.set(c, offset); offset += c.length; }
        this._pcmBuffer  = [];
        this._pcmSamples = 0;
        this._socket?.emit("audio_input", merged.buffer);
      }
    };
    source.connect(this._processor);
    this._processor.connect(this._audioCtx.destination);
  }

  _stopMic() {
    this._processor?.disconnect();
    this._micStream?.getTracks().forEach((t) => t.stop());
    this._processor  = null;
    this._micStream  = null;
  }

  // -------------------------------------------------------------------------
  // Audio playback (24 kHz PCM from Nova Sonic)
  // -------------------------------------------------------------------------

  _enqueueAudio(chunk) {
    if (this._muted) return;
    if (!this._playCtx) this._playCtx = new AudioContext({ sampleRate: 24_000 });
    this._playQueue.push(chunk);
    if (!this._playBusy) this._drainQueue();
  }

  async _drainQueue() {
    this._playBusy = true;
    if (this._playQueue.length > 0) {
      this.dispatchEvent(new CustomEvent("audio_start"));
    }
    while (this._playQueue.length > 0) {
      await this._playPcm(this._playQueue.shift());
    }
    this.dispatchEvent(new CustomEvent("audio_end"));
    this._playBusy = false;
  }

  _playPcm(chunk) {
    return new Promise((resolve) => {
      const i16    = new Int16Array(chunk instanceof ArrayBuffer ? chunk : chunk.buffer);
      const f32    = new Float32Array(i16.length);
      for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 0x8000;
      const buffer = this._playCtx.createBuffer(1, f32.length, 24_000);
      buffer.getChannelData(0).set(f32);
      const source = this._playCtx.createBufferSource();
      source.buffer  = buffer;
      source.connect(this._playCtx.destination);
      source.onended = resolve;
      source.start();
    });
  }
}
