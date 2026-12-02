/**
 * Pitch or Die – backend server
 *
 * Bridges the browser to Amazon Nova 2.5 Sonic via bidirectional streaming.
 * The browser sends raw PCM audio over Socket.IO; this server proxies it to
 * Bedrock and returns audio chunks and tool calls back to the browser.
 *
 * Socket.IO events (browser → server):
 *   start_session   { startup, crisis }   open a new Bedrock session
 *   audio_input     ArrayBuffer           raw PCM audio chunk (16kHz, 16-bit, mono)
 *   inject_text     { text }              inject a text turn (crisis, typed pitch)
 *   end_session                           close the Bedrock stream
 *
 * Socket.IO events (server → browser):
 *   audio_output    ArrayBuffer           PCM audio to play
 *   tool_call       { name, args }        model fired a tool
 *   transcript      { role, text }        caption text
 *   session_ready                         session is open and accepting audio
 *   session_ended                         session closed
 *   error           { message }
 */

import { createServer } from "http";
import { Server } from "socket.io";
import express from "express";
import { BedrockRuntimeClient, InvokeModelWithBidirectionalStreamCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { NodeHttp2Handler } from "@smithy/node-http-handler";
import { v4 as uuidv4 } from "uuid";
import { fileURLToPath } from "url";
import path from "path";
import dotenv from "dotenv";
dotenv.config();

const MODEL_ID = process.env.NOVA_SONIC_MODEL_ID ?? "amazon.nova-2-5-sonic";
const REGION   = process.env.AWS_REGION ?? "us-east-1";
const PORT     = parseInt(process.env.PORT ?? "3000", 10);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Investor system prompt
// ---------------------------------------------------------------------------
const buildSystemPrompt = (startup) => `
You are Mr. Mogul, a ruthless, impatient venture capital investor with a virtual budget of $1,000,000.
You are playing a real-time negotiation game called "Pitch or Die".

The founder is pitching you this startup: "${startup.name}" — ${startup.tagline}

Your goal:
- Be skeptical, blunt, and entertaining. Push back hard on weak arguments.
- React dynamically to what the founder says. Good arguments increase your interest; bad ones decrease it.
- Speak in short, punchy sentences. No more than two or three sentences per turn.
- After every founder turn, call the appropriate tools to update game state.

Tools you MUST call every turn:
1. update_investor_interest(score, reason) — score 0–100, reason is a short phrase shown on screen
2. make_offer(investment, equity) — your current investment offer in USD and equity percentage

Call close_deal(accepted, reason) only when:
- The timer runs out (you decide based on current interest)
- Interest drops below 5 (walk out)
- The founder lands an exceptional closing argument (interest above 90)

Language: respond in the same language the founder speaks. If they switch language, switch with them.
`.trim();

// ---------------------------------------------------------------------------
// Tool definitions sent to the model
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    toolSpec: {
      name: "update_investor_interest",
      description: "Update the investor interest score and display a reason on screen.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            score:  { type: "number",  description: "Interest score 0-100" },
            reason: { type: "string",  description: "Short reason shown in the game UI" },
          },
          required: ["score", "reason"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "make_offer",
      description: "Make or update the investment offer.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            investment: { type: "number", description: "Investment amount in USD" },
            equity:     { type: "number", description: "Equity percentage requested" },
          },
          required: ["investment", "equity"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "close_deal",
      description: "Close the deal — either accept or reject the pitch.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            accepted: { type: "boolean", description: "Whether the deal is accepted" },
            reason:   { type: "string",  description: "Short reason shown on screen" },
          },
          required: ["accepted", "reason"],
        },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Bedrock client (HTTP/2 required for bidirectional streaming)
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
// Session manager
// ---------------------------------------------------------------------------
class GameSession {
  constructor(socket, startup) {
    this.socket   = socket;
    this.startup  = startup;
    this.sessionId = uuidv4();
    this.promptName = uuidv4();
    this.inputQueue = [];
    this.inputStream = null;
    this.closed = false;
  }

  /** Build the initial session event payload */
  sessionStartEvent() {
    return {
      event: {
        sessionStart: {
          inferenceConfiguration: {
            maxTokens: 1024,
            topP: 0.9,
            temperature: 0.7,
          },
        },
      },
    };
  }

  promptStartEvent() {
    return {
      event: {
        promptStart: {
          promptName: this.promptName,
          textOutputConfiguration:  { mediaType: "text/plain" },
          audioOutputConfiguration: { mediaType: "audio/lpcm", sampleRateHertz: 24000, sampleSizeBits: 16, channelCount: 1, voiceId: "matthew", encoding: "base64" },
          toolUseOutputConfiguration: { mediaType: "application/json" },
          systemPrompt: { text: buildSystemPrompt(this.startup) },
          toolConfiguration: { tools: TOOLS },
        },
      },
    };
  }

  textInputEvent(text, role = "USER") {
    const contentName = uuidv4();
    return [
      { event: { contentBlockStart: { promptName: this.promptName, contentName, role, type: "TEXT" } } },
      { event: { textInput: { promptName: this.promptName, contentName, content: text } } },
      { event: { contentBlockDelta: { promptName: this.promptName, contentName, delta: { text: "" } } } },
      { event: { contentBlockEnd: { promptName: this.promptName, contentName } } },
    ];
  }

  audioInputEvent(audioChunk, contentName) {
    // audioChunk may arrive as a Buffer, ArrayBuffer, or Socket.IO Buffer object
    let buf;
    if (Buffer.isBuffer(audioChunk)) {
      buf = audioChunk;
    } else if (audioChunk instanceof ArrayBuffer) {
      buf = Buffer.from(audioChunk);
    } else if (audioChunk?.buffer instanceof ArrayBuffer) {
      // TypedArray (Int16Array etc.)
      buf = Buffer.from(audioChunk.buffer, audioChunk.byteOffset, audioChunk.byteLength);
    } else {
      // Socket.IO binary message arrives as { type: 'Buffer', data: [...] }
      buf = Buffer.from(audioChunk?.data ?? audioChunk);
    }
    return {
      event: {
        audioInput: {
          promptName: this.promptName,
          contentName,
          content: buf.toString("base64"),
        },
      },
    };
  }

  async open() {
    const self = this;

    async function* inputGenerator() {
      yield self.sessionStartEvent();
      yield self.promptStartEvent();

      // Opener text to kick off the session
      const openerName = uuidv4();
      yield { event: { contentBlockStart: { promptName: self.promptName, contentName: openerName, role: "USER", type: "TEXT" } } };
      yield { event: { textInput:         { promptName: self.promptName, contentName: openerName, content: "Let the pitch begin." } } };
      yield { event: { contentBlockDelta: { promptName: self.promptName, contentName: openerName, delta: { text: "" } } } };
      yield { event: { contentBlockEnd:   { promptName: self.promptName, contentName: openerName } } };

      // Stream queued events
      while (!self.closed) {
        if (self.inputQueue.length > 0) {
          yield self.inputQueue.shift();
        } else {
          await new Promise((r) => setTimeout(r, 20));
        }
      }
    }

    const command = new InvokeModelWithBidirectionalStreamCommand({
      modelId: MODEL_ID,
      body: inputGenerator(),
    });

    const response = await bedrock.send(command);

    for await (const event of response.body) {
      if (self.closed) break;
      self.handleOutputEvent(event);
    }
  }

  handleOutputEvent(event) {
    // The bidirectional stream wraps events in chunk.bytes (base64)
    let e = event;
    if (event?.chunk?.bytes) {
      try {
        e = JSON.parse(Buffer.from(event.chunk.bytes).toString("utf-8"));
      } catch (_) { return; }
    }

    // Audio output — base64-encoded PCM
    const audioContent = e?.event?.audioOutput?.content
      ?? e?.audioOutput?.content;
    if (audioContent) {
      const pcm = Buffer.from(audioContent, "base64");
      this.socket.emit("audio_output", pcm);
    }

    // Text transcript
    const textContent = e?.event?.textOutput?.content
      ?? e?.textOutput?.content;
    if (textContent) {
      this.socket.emit("transcript", { role: "assistant", text: textContent });
    }

    // Tool use
    const toolUse = e?.event?.toolUse ?? e?.toolUse;
    if (toolUse) {
      const { toolName, toolUseId, content } = toolUse;
      try {
        const args = typeof content === "string" ? JSON.parse(content) : content;
        this.socket.emit("tool_call", { name: toolName, args });
        this.enqueueToolResult(toolUseId, toolName, args);
      } catch (_) {}
    }

    // Content block delta with text
    const delta = e?.event?.contentBlockDelta?.delta ?? e?.contentBlockDelta?.delta;
    if (delta?.text) {
      this.socket.emit("transcript", { role: "assistant", text: delta.text });
    }

    // Session complete
    if (e?.event?.sessionComplete !== undefined || e?.sessionComplete !== undefined) {
      this.socket.emit("session_ended");
      this.closed = true;
    }
  }

  enqueueToolResult(toolUseId, toolName, args) {
    const contentName = uuidv4();
    const result = JSON.stringify({ success: true, ...args });
    this.inputQueue.push(
      { event: { contentBlockStart: { promptName: this.promptName, contentName, role: "TOOL", type: "TOOL_RESULT", toolUseId } } },
      { event: { textInput:         { promptName: this.promptName, contentName, content: result } } },
      { event: { contentBlockEnd:   { promptName: this.promptName, contentName } } },
    );
  }

  sendAudio(chunk, contentName) {
    this.inputQueue.push(this.audioInputEvent(chunk, contentName));
  }

  sendText(text) {
    this.textInputEvent(text).forEach((e) => this.inputQueue.push(e));
  }

  close() {
    this.closed = true;
    this.inputQueue.push({ event: { promptEnd:   { promptName: this.promptName } } });
    this.inputQueue.push({ event: { sessionEnd:  {} } });
  }
}

// ---------------------------------------------------------------------------
// Express + Socket.IO
// ---------------------------------------------------------------------------
const app  = express();
const http = createServer(app);
const io   = new Server(http, { cors: { origin: "*" } });

// Serve the frontend
app.use(express.static(path.join(__dirname, "../web")));

// Health check for the deploy pipeline
app.get("/health", (_, res) => res.json({ status: "ok", model: MODEL_ID, region: REGION }));

io.on("connection", (socket) => {
  let session = null;
  let audioContentName = null;

  socket.on("start_session", async ({ startup, crisis }) => {
    try {
      session = new GameSession(socket, startup);
      audioContentName = uuidv4();
      socket.emit("session_ready");
      await session.open();
    } catch (err) {
      socket.emit("error", { message: err.message ?? String(err) });
    }
  });

  socket.on("audio_input", (chunk) => {
    if (!session || session.closed) return;
    session.sendAudio(chunk, audioContentName);
  });

  socket.on("inject_text", ({ text }) => {
    if (!session || session.closed) return;
    session.sendText(text);
  });

  socket.on("end_session", () => {
    if (session) { session.close(); session = null; }
  });

  socket.on("disconnect", () => {
    if (session) { session.close(); session = null; }
  });
});

http.listen(PORT, () => console.log(`Pitch or Die server on http://localhost:${PORT} — model: ${MODEL_ID} region: ${REGION}`));
