/**
 * investor-sonic.js
 *
 * Live investor adapter — connects to the backend via Socket.IO, streams
 * microphone audio to Nova 2.5 Sonic and plays back the response.
 *
 * Implements the same event contract as investor-mock.js so main.js needs
 * no changes other than the import line.
 *
 * Events emitted on the returned object (extends EventTarget):
 *   tool_call   CustomEvent({ detail: { name, args } })
 *   transcript  CustomEvent({ detail: { role, text } })
 *   ready                 session is open
 *   ended                 session closed
 *   error       CustomEvent({ detail: { message } })
 */

const SOCKET_URL = window.location.origin; // same host as the Express server
const SAMPLE_RATE = 16_000; // mic capture rate (Nova Sonic expects 16 kHz)
const CHUNK_MS    = 100;    // send audio every 100 ms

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
    this._chunkSamples = Math.floor(SAMPLE_RATE * CHUNK_MS / 1000);
    this._muted       = false;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /** Open the socket, start the Bedrock session, start the microphone. */
  async start(startup) {
    const { io } = await import("https://cdn.socket.io/4.8.1/socket.io.esm.min.js");
    this._socket = io(SOCKET_URL, { transports: ["websocket"] });

    this._socket.on("session_ready",  ()        => this.dispatchEvent(new CustomEvent("ready")));
    this._socket.on("session_ended",  ()        => { this._stopMic(); this.dispatchEvent(new CustomEvent("ended")); });
    this._socket.on("error",          ({ message }) => this.dispatchEvent(new CustomEvent("error", { detail: { message } })));
    this._socket.on("transcript",     (data)    => this.dispatchEvent(new CustomEvent("transcript", { detail: data })));
    this._socket.on("tool_call",      (data)    => this.dispatchEvent(new CustomEvent("tool_call",  { detail: data })));
    this._socket.on("audio_output",   (chunk)   => this._enqueueAudio(chunk));

    this._socket.emit("start_session", { startup });

    await this._startMic();
  }

  /** Inject a text turn (typed pitch or crisis message). */
  sendText(text) {
    this._socket?.emit("inject_text", { text });
  }

  /** Close the session and release audio resources. */
  stop() {
    this._socket?.emit("end_session");
    this._stopMic();
    this._socket?.disconnect();
    this._socket = null;
  }

  setMuted(value) {
    this._muted = value;
  }

  // -------------------------------------------------------------------------
  // Microphone capture
  // -------------------------------------------------------------------------

  async _startMic() {
    this._audioCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
    this._micStream = await navigator.mediaDevices.getUserMedia({ audio: { sampleRate: SAMPLE_RATE, channelCount: 1, echoCancellation: true, noiseSuppression: true } });

    const source = this._audioCtx.createMediaStreamSource(this._micStream);
    // ScriptProcessorNode is deprecated but universally supported in browsers
    this._processor = this._audioCtx.createScriptProcessor(4096, 1, 1);

    this._processor.onaudioprocess = (e) => {
      const float32 = e.inputBuffer.getChannelData(0);
      // Convert float32 → int16 PCM
      const int16 = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        const s = Math.max(-1, Math.min(1, float32[i]));
        int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this._pcmBuffer.push(int16);
      this._pcmSamples += int16.length;

      if (this._pcmSamples >= this._chunkSamples) {
        // Merge buffered chunks into one ArrayBuffer and send
        const merged = new Int16Array(this._pcmSamples);
        let offset = 0;
        for (const chunk of this._pcmBuffer) { merged.set(chunk, offset); offset += chunk.length; }
        this._pcmBuffer   = [];
        this._pcmSamples  = 0;
        this._socket?.emit("audio_input", merged.buffer);
      }
    };

    source.connect(this._processor);
    this._processor.connect(this._audioCtx.destination);
  }

  _stopMic() {
    this._processor?.disconnect();
    this._micStream?.getTracks().forEach((t) => t.stop());
    this._audioCtx?.close();
    this._processor = this._audioCtx = this._micStream = null;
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
    while (this._playQueue.length > 0) {
      const chunk = this._playQueue.shift();
      await this._playPcm(chunk);
    }
    this._playBusy = false;
  }

  _playPcm(chunk) {
    return new Promise((resolve) => {
      const int16 = new Int16Array(chunk instanceof ArrayBuffer ? chunk : chunk.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 0x8000;

      const buffer = this._playCtx.createBuffer(1, float32.length, 24_000);
      buffer.getChannelData(0).set(float32);

      const source = this._playCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(this._playCtx.destination);
      source.onended = resolve;
      source.start();
    });
  }
}
