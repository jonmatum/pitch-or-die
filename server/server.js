/**
 * Pitch or Die – backend server
 *
 * Bridges the browser to Amazon Nova 2.5 Sonic via bidirectional streaming.
 *
 * Uses the AWS SDK for all signing and HTTP/2 transport (proven to work).
 * Event names follow the official Python SDK sample exactly.
 * Push-to-talk: browser holds SPEAK button → mic streams → server streams to Bedrock.
 * When button released → server closes audio block → Nova Sonic responds.
 *
 * Socket.IO events (browser → server):
 *   start_session   { startup }     open a new Bedrock session
 *   audio_input     Buffer          raw PCM (16 kHz, 16-bit, mono)
 *   stop_speaking                   close audio block, trigger model response
 *   inject_text     { text }        typed pitch or crisis message
 *   end_session                     close the stream
 *
 * Socket.IO events (server → browser):
 *   session_ready                   session accepted, speak button enabled
 *   audio_output    Buffer          24 kHz PCM to play
 *   interrupted                     barge-in: drop any queued playback
 *   tool_call       { name, args }  model fired a tool
 *   transcript      { role, text }  caption text ("assistant" or "user")
 *   session_ended                   stream closed
 *   error           { message }
 */

import { createServer }   from "http";
import { Server }         from "socket.io";
import express            from "express";
import {
  BedrockRuntimeClient,
  InvokeModelWithBidirectionalStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { NodeHttp2Handler }      from "@smithy/node-http-handler";
import { randomUUID }            from "crypto";
import { existsSync }            from "fs";
import { fileURLToPath }         from "url";
import path                      from "path";
import dotenv                    from "dotenv";
dotenv.config();

const MODEL_ID  = process.env.NOVA_SONIC_MODEL_ID ?? "amazon.nova-2-5-sonic";
const REGION    = process.env.AWS_REGION           ?? "us-east-1";
const PORT      = parseInt(process.env.PORT        ?? "3000", 10);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const enc       = new TextEncoder();

// Guard rails: the socket endpoint is unauthenticated and every session costs money.
const MAX_SESSIONS    = parseInt(process.env.MAX_SESSIONS    ?? "10",     10);
const SESSION_MAX_MS  = parseInt(process.env.SESSION_MAX_MS  ?? "180000", 10);
const MAX_PER_IP      = parseInt(process.env.MAX_SESSIONS_PER_IP ?? "5", 10);
// Extra browser origins allowed to open a socket (comma-separated), besides the page's own host.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
const MAX_AUDIO_CHUNK = 64 * 1024;   // bytes per audio_input message
const MAX_TEXT_CHARS  = 500;

// Nova Sonic decides a user turn is over by detecting silence in the audio stream.
// Closing the audio block alone does not trigger a reply, and text turns are only
// answered while audio frames are flowing. So after a turn we stream a short burst of
// silence (100 ms of 16 kHz, 16-bit mono PCM per frame).
const SILENCE_FRAME = Buffer.alloc(3200).toString("base64");
const SILENCE_MS    = 1500;
const DEBUG_EVENTS    = process.env.DEBUG_EVENTS === "1";   // log every Bedrock output event

// The frontend lives in ./web inside the Docker image and in ../web in the repo.
const WEB_DIR = [path.join(__dirname, "web"), path.join(__dirname, "..", "web")]
  .find((dir) => existsSync(path.join(dir, "index.html")));

// ---------------------------------------------------------------------------
// Bedrock client  — HTTP/2 required, AWS SDK handles all SigV4 signing
// ---------------------------------------------------------------------------
const bedrock = new BedrockRuntimeClient({
  region: REGION,
  credentials: fromNodeProviderChain(),
  requestHandler: new NodeHttp2Handler({
    requestTimeout: 300_000,
    sessionTimeout: 300_000,
  }),
});

// ---------------------------------------------------------------------------
// Investor system prompt
// ---------------------------------------------------------------------------
const buildSystemPrompt = (startup) => `
You are Mr. Mogul, a ruthless, impatient venture capital investor with a virtual budget of $1,000,000.
You are playing a real-time negotiation game called Pitch or Die.

The founder is pitching you this startup: "${startup.name}" — ${startup.tagline}

Rules:
- Be skeptical, blunt and entertaining. Push back hard on weak arguments.
- Speak in short punchy sentences. Two or three sentences per turn maximum.
- React dynamically: good arguments raise your interest, bad ones lower it.
- After every founder turn call the appropriate tools to update game state.
- Respond in the same language the founder speaks.

You MUST call these tools after every founder turn:
1. update_investor_interest(score, reason) — score 0-100
2. make_offer(investment, equity) — USD amount and equity percent

Call close_deal(accepted, reason) only when interest drops below 5 or exceeds 90, or on time-is-up.
`.trim();

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------
// Nova Sonic expects inputSchema.json as a JSON *string*, not an object.
const schema = (properties, required) => JSON.stringify({ type: "object", properties, required });

const TOOLS = [
  {
    toolSpec: {
      name: "update_investor_interest",
      description: "Update the investor interest score shown on screen.",
      inputSchema: { json: schema({ score: { type: "number", description: "Interest 0-100" }, reason: { type: "string", description: "Short reason shown on screen" } }, ["score", "reason"]) },
    },
  },
  {
    toolSpec: {
      name: "make_offer",
      description: "Make or update the investment offer.",
      inputSchema: { json: schema({ investment: { type: "number", description: "USD amount" }, equity: { type: "number", description: "Equity percent" } }, ["investment", "equity"]) },
    },
  },
  {
    toolSpec: {
      name: "close_deal",
      description: "Close the deal — accept or reject the pitch.",
      inputSchema: { json: schema({ accepted: { type: "boolean", description: "Deal accepted?" }, reason: { type: "string", description: "Short reason shown on screen" } }, ["accepted", "reason"]) },
    },
  },
];

// ---------------------------------------------------------------------------
// GameSession  — one per Socket.IO connection
// ---------------------------------------------------------------------------
const activeSessions = new Set();

class GameSession {
  constructor(socket, startup) {
    this.socket      = socket;
    this.startup     = startup;
    this.promptName  = randomUUID();
    this.audioCn     = randomUUID();
    this.isActive    = true;
    this.audioOpen   = false;
    this._micBytes   = 0;          // microphone bytes sent in the current audio block
    this._blockBytes = 0;          // all bytes (mic + silence) sent in the current audio block

    // Output parsing state
    this._role         = null;     // role of the content block being received
    this._emitText     = true;     // false for the duplicate FINAL copy of assistant text
    this._pendingTool  = null;     // toolUse waiting for its contentEnd

    // Event queue + signal for the SDK async iterable
    this._queue   = [];
    this._resolve = null;
    this._closed  = false;

    // Bedrock aborts the stream after ~55 s without audio bytes, so idle players need a heartbeat.
    this._lastAudioAt = Date.now();
    this._keepAlive = setInterval(() => {
      if (this.isActive && this.audioOpen && Date.now() - this._lastAudioAt > 3000) this._sendSilence(100);
    }, 3000);

    // Hard cap on session length so an abandoned tab cannot run up cost.
    this._maxTimer = setTimeout(() => {
      if (!this.isActive) return;
      this.socket.emit("session_ended");
      this.close();
    }, SESSION_MAX_MS);
  }

  // ---- enqueue an event for Bedrock ----
  _enqueue(eventObj) {
    if (this._closed) return;
    this._queue.push({ chunk: { bytes: enc.encode(JSON.stringify(eventObj)) } });
    this._wake();
  }

  _wake() {
    if (this._resolve) { const r = this._resolve; this._resolve = null; r(); }
  }

  // ---- async iterable the SDK consumes ----
  _makeIterable() {
    const session = this;
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          while (true) {
            if (session._queue.length > 0) {
              return { value: session._queue.shift(), done: false };
            }
            if (session._closed) return { value: undefined, done: true };
            await new Promise(r => { session._resolve = r; });
          }
        },
      }),
    };
  }

  // ---- send helpers (event names follow the official Nova 2 Sonic samples) ----
  // interactive=true makes the model answer (user turns); false is context only (system prompt).
  _sendText(text, role, interactive) {
    const cn = randomUUID();
    this._enqueue({ event: { contentStart: { promptName: this.promptName, contentName: cn, type: "TEXT", interactive, role, textInputConfiguration: { mediaType: "text/plain" } } } });
    this._enqueue({ event: { textInput:    { promptName: this.promptName, contentName: cn, content: text } } });
    this._enqueue({ event: { contentEnd:   { promptName: this.promptName, contentName: cn } } });
  }

  _openAudioBlock() {
    this._enqueue({ event: { contentStart: { promptName: this.promptName, contentName: this.audioCn, type: "AUDIO", interactive: true, role: "USER", audioInputConfiguration: { audioType: "SPEECH", encoding: "base64", mediaType: "audio/lpcm", sampleRateHertz: 16000, sampleSizeBits: 16, channelCount: 1 } } } });
    this.audioOpen   = true;
    this._micBytes   = 0;
    this._blockBytes = 0;
  }

  _sendSilence(ms) {
    if (!this.audioOpen) return;
    this._lastAudioAt = Date.now();
    for (let i = 0; i < Math.ceil(ms / 100); i++) {
      this._enqueue({ event: { audioInput: { promptName: this.promptName, contentName: this.audioCn, content: SILENCE_FRAME } } });
      this._blockBytes += 3200;
    }
  }

  // ---- public API ----

  sendAudio(chunk) {
    if (!this.isActive || !this.audioOpen) return;
    let buf;
    if (Buffer.isBuffer(chunk))                    buf = chunk;
    else if (chunk instanceof ArrayBuffer)         buf = Buffer.from(chunk);
    else if (ArrayBuffer.isView(chunk))            buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else return;
    if (buf.length === 0 || buf.length > MAX_AUDIO_CHUNK) return;
    this._lastAudioAt = Date.now();
    this._micBytes   += buf.length;
    this._blockBytes += buf.length;
    this._enqueue({ event: { audioInput: { promptName: this.promptName, contentName: this.audioCn, content: buf.toString("base64") } } });
  }

  stopSpeaking() {
    // Nothing was streamed since the last release (e.g. a tap): do not send an empty turn.
    if (!this.isActive || !this.audioOpen || this._micBytes === 0) return;
    // Trailing silence lets the model's turn detection fire, then close the block.
    this._sendSilence(SILENCE_MS);
    this._enqueue({ event: { contentEnd: { promptName: this.promptName, contentName: this.audioCn } } });
    this.audioOpen = false;
    // Open a fresh block for the next push-to-talk turn.
    this.audioCn = randomUUID();
    this._openAudioBlock();
  }

  sendText(text) {
    if (!this.isActive) return;
    // Text is sent as its own interactive USER block; the audio block stays open and
    // a burst of silence gets the model to answer it.
    this._sendText(text, "USER", true);
    this._sendSilence(SILENCE_MS);
  }

  close() {
    if (this._closed) return;
    clearTimeout(this._maxTimer);
    clearInterval(this._keepAlive);
    activeSessions.delete(this);
    this.isActive = false;
    if (this.audioOpen) {
      // Bedrock rejects closing an audio block that never received data.
      if (this._blockBytes === 0) this._sendSilence(100);
      this._enqueue({ event: { contentEnd: { promptName: this.promptName, contentName: this.audioCn } } });
      this.audioOpen = false;
    }
    this._enqueue({ event: { promptEnd: { promptName: this.promptName } } });
    this._enqueue({ event: { sessionEnd: {} } });
    this._closed = true;   // set after the closing events so they are still flushed
    this._wake();
  }

  // ---- open the Bedrock session ----
  async open() {
    activeSessions.add(this);

    // Setup all events before the stream opens
    this._enqueue({ event: { sessionStart: { inferenceConfiguration: { maxTokens: 1024, topP: 0.9, temperature: 0.7 } } } });
    this._enqueue({ event: { promptStart: {
      promptName:                 this.promptName,
      textOutputConfiguration:    { mediaType: "text/plain" },
      audioOutputConfiguration:   { audioType: "SPEECH", encoding: "base64", mediaType: "audio/lpcm", sampleRateHertz: 24000, sampleSizeBits: 16, channelCount: 1, voiceId: "matthew" },
      toolUseOutputConfiguration: { mediaType: "application/json" },
      toolConfiguration:          { tools: TOOLS },
    } } });

    // System prompt as SYSTEM role text block (context only)
    this._sendText(buildSystemPrompt(this.startup), "SYSTEM", false);

    // Open audio content block
    this._openAudioBlock();

    // Notify browser — session is ready
    this.socket.emit("session_ready");

    // Send the command and stream responses
    const command = new InvokeModelWithBidirectionalStreamCommand({
      modelId: MODEL_ID,
      body:    this._makeIterable(),
    });

    try {
      const response = await bedrock.send(command);
      for await (const raw of response.body) {
        if (!this.isActive) break;
        this._handleResponse(raw);
      }
      // Stream ended on its own (model finished or Bedrock closed it)
      if (this.isActive) this.socket.emit("session_ended");
    } catch (err) {
      if (this.isActive) {
        console.error(`[${this.socket.id}] Bedrock error:`, err.message);
        this.socket.emit("error", { message: err.message });
      }
    } finally {
      this.close();
    }
  }

  _handleResponse(raw) {
    let e;
    try {
      e = raw?.chunk?.bytes
        ? JSON.parse(Buffer.from(raw.chunk.bytes).toString("utf-8"))
        : raw;
    } catch (_) { return; }

    const ev = e?.event ?? e;
    if (!ev) return;
    if (DEBUG_EVENTS) console.log(`[${this.socket.id}] <-`, JSON.stringify(ev).replace(/"content":"[A-Za-z0-9+/=]{40,}"/, '"content":"<audio>"').slice(0, 300));

    // New content block: remember its role and whether its text should be shown.
    if (ev.contentStart) {
      this._role = ev.contentStart.role ?? null;
      this._emitText = true;
      if (ev.contentStart.additionalModelFields) {
        try {
          // SPECULATIVE text arrives ahead of the audio, FINAL repeats it afterwards.
          const fields = JSON.parse(ev.contentStart.additionalModelFields);
          this._emitText = fields.generationStage !== "FINAL";
        } catch (_) {}
      }
    }

    // Audio output
    if (ev.audioOutput?.content) {
      this.socket.emit("audio_output", Buffer.from(ev.audioOutput.content, "base64"));
    }

    // Text output: assistant caption, user speech recognition, or a barge-in marker
    if (ev.textOutput?.content) {
      const text = ev.textOutput.content;
      if (/"interrupted"\s*:\s*true/.test(text)) {
        this.socket.emit("interrupted");
      } else if (this._role === "USER") {
        this.socket.emit("transcript", { role: "user", text });
      } else if (this._emitText) {
        this.socket.emit("transcript", { role: "assistant", text });
      }
    }

    // Tool use: Nova sends the call, then contentEnd (type TOOL); the result goes back after that.
    if (ev.toolUse) {
      this._pendingTool = ev.toolUse;
    }
    if (ev.contentEnd?.type === "TOOL" && this._pendingTool) {
      const { toolName, toolUseId, content } = this._pendingTool;
      this._pendingTool = null;
      try {
        const args = typeof content === "string" ? JSON.parse(content) : (content ?? {});
        this.socket.emit("tool_call", { name: toolName, args });
        this._sendToolResult(toolUseId, args);
      } catch (err) {
        console.error(`[${this.socket.id}] bad tool payload for ${toolName}:`, err.message);
      }
    }
  }

  _sendToolResult(toolUseId, args) {
    const cn = randomUUID();
    this._enqueue({ event: { contentStart: { promptName: this.promptName, contentName: cn, interactive: false, type: "TOOL", role: "TOOL", toolResultInputConfiguration: { toolUseId, type: "TEXT", textInputConfiguration: { mediaType: "text/plain" } } } } });
    this._enqueue({ event: { toolResult: { promptName: this.promptName, contentName: cn, content: JSON.stringify({ success: true, ...args }) } } });
    this._enqueue({ event: { contentEnd: { promptName: this.promptName, contentName: cn } } });
  }
}

// ---------------------------------------------------------------------------
// Input validation (socket payloads come from untrusted browsers)
// ---------------------------------------------------------------------------
const clean = (value, max) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
// Startup fields are interpolated inside quotes in the system prompt.
const label = (value, max) => clean(value, max).replace(/"/g, "'");

function parseStartup(payload) {
  const name    = label(payload?.startup?.name, 80);
  const tagline = label(payload?.startup?.tagline, 160);
  return name ? { name, tagline } : null;
}

// ---------------------------------------------------------------------------
// Express + Socket.IO
// ---------------------------------------------------------------------------
const app  = express();
const http = createServer(app);

// Browsers always send Origin on WebSocket upgrades. Accept only the page's own host
// (CloudFront forwards the viewer Host header) or an explicitly allowed origin, so other
// sites cannot open sessions on a visitor's behalf. Non-browser clients send no Origin and
// are limited by the session caps and WAF instead.
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try { return new URL(origin).host === req.headers.host; } catch (_) { return false; }
}

// The viewer address is the entry CloudFront appended; ALB appends the CloudFront edge after it.
function clientIp(socket) {
  const xff = String(socket.handshake.headers["x-forwarded-for"] ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  if (xff.length >= 2) return xff[xff.length - 2];
  return xff[0] ?? socket.handshake.address;
}

const io = new Server(http, {
  maxHttpBufferSize: 1e6,
  allowRequest: (req, callback) => callback(null, originAllowed(req)),
});

if (WEB_DIR) app.use(express.static(WEB_DIR));
else console.warn("web/ directory not found; serving API only");
app.get("/health", (_, res) => res.json({ status: "ok", model: MODEL_ID, region: REGION }));

io.on("connection", (socket) => {
  let session = null;
  const log = (msg) => console.log(`[${socket.id}] ${msg}`);
  // Never let a malformed event take the process down.
  const safe = (fn) => (...args) => {
    try {
      const out = fn(...args);
      if (out?.catch) out.catch((err) => console.error(`[${socket.id}] handler error:`, err.message));
    } catch (err) {
      console.error(`[${socket.id}] handler error:`, err.message);
    }
  };
  log("connected");

  socket.on("start_session", safe(async (payload) => {
    const startup = parseStartup(payload);
    if (!startup) { socket.emit("error", { message: "Invalid startup" }); return; }
    if (session) { session.close(); session = null; }
    const ip = clientIp(socket);
    const fromIp = [...activeSessions].filter((s) => s.ip === ip).length;
    if (fromIp >= MAX_PER_IP) { socket.emit("error", { message: "Too many sessions from your address" }); return; }
    if (activeSessions.size >= MAX_SESSIONS) { socket.emit("error", { message: "Server busy, try again shortly" }); return; }
    log(`start_session: ${startup.name}`);
    const current = new GameSession(socket, startup);
    current.ip = ip;
    session = current;
    await current.open();
    if (session === current) session = null;
  }));

  socket.on("audio_input",    safe((chunk) => session?.sendAudio(chunk)));
  socket.on("start_speaking", safe(() => { /* audio block is already open */ }));
  socket.on("stop_speaking",  safe(() => { log(`stop_speaking (${session?._micBytes ?? 0} mic bytes)`); session?.stopSpeaking(); }));
  socket.on("inject_text",    safe((payload) => {
    const text = clean(payload?.text, MAX_TEXT_CHARS);
    if (!text) return;
    log(`inject: ${text.slice(0, 60)}`);
    session?.sendText(text);
  }));
  socket.on("end_session",    safe(() => { log("end_session"); session?.close(); session = null; }));
  socket.on("disconnect",     safe(() => { log("disconnected"); session?.close(); session = null; }));
});

process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));

// ECS sends SIGTERM on deploy: end Bedrock streams cleanly before exiting.
process.on("SIGTERM", () => {
  console.log("SIGTERM received, closing sessions");
  for (const s of activeSessions) s.close();
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});

http.listen(PORT, () =>
  console.log(`Pitch or Die server on :${PORT}  model=${MODEL_ID}  region=${REGION}  web=${WEB_DIR ?? "none"}`)
);
