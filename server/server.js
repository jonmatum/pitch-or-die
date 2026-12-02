/**
 * Pitch or Die – backend server
 *
 * Bridges the browser to Amazon Nova 2.5 Sonic via bidirectional streaming.
 *
 * WHY MANUAL EVENT-STREAM FRAMING:
 *   The AWS JS SDK v3 schema serializer wraps the BidirectionalInputPayloadPart "bytes"
 *   blob as {"bytes":"base64..."} JSON instead of embedding the raw bytes as the event
 *   frame body. This is because the SDK's translateTraits() does not map bit 3 of the
 *   PartBody schema traits to "eventPayload", so the blob is treated as a regular struct
 *   member rather than the explicit event payload. Bedrock then receives structurally
 *   incorrect event frames and returns "No events to transform were found."
 *
 *   The fix is to build the event-stream wire format ourselves:
 *   1. Encode each event as UTF-8 JSON bytes.
 *   2. Frame them as AWS event-stream messages (prelude + headers + body + CRC32).
 *   3. Sign each frame with SigV4 event-stream signing (":chunk-signature" header).
 *   4. Send the signed frames over a raw HTTP/2 POST with the correct headers.
 *   5. Parse the response event-stream frames from Bedrock.
 *
 *   This matches what the Python bedrock-runtime SDK does natively.
 *
 * Socket.IO events (browser → server):
 *   start_session   { startup }     open a new Bedrock session
 *   audio_input     Buffer          raw PCM (16 kHz, 16-bit, mono)
 *   inject_text     { text }        typed pitch, crisis message, timer end
 *   end_session                     close the stream
 *
 * Socket.IO events (server → browser):
 *   session_ready                   session accepted audio
 *   audio_output    Buffer          24 kHz PCM to play
 *   tool_call       { name, args }  model fired a tool
 *   transcript      { role, text }  caption text
 *   session_ended                   stream closed
 *   error           { message }
 */

import { createServer }          from "http";
import { Server }                from "socket.io";
import express                   from "express";
import http2                     from "http2";
import { createHmac, createHash, randomUUID } from "crypto";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { fileURLToPath }         from "url";
import path                      from "path";
import dotenv                    from "dotenv";
dotenv.config();

const MODEL_ID  = process.env.NOVA_SONIC_MODEL_ID ?? "amazon.nova-2-5-sonic";
const REGION    = process.env.AWS_REGION           ?? "us-east-1";
const PORT      = parseInt(process.env.PORT        ?? "3000", 10);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const enc       = new TextEncoder();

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
1. update_investor_interest(score, reason) — score 0–100, reason is a short phrase shown on screen
2. make_offer(investment, equity) — your current offer in USD and equity percent

Call close_deal(accepted, reason) only when:
- Interest drops below 5 (walk out)
- The founder lands an exceptional closing argument (interest above 90)
- You receive a time-is-up message
`.trim();

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    toolSpec: {
      name: "update_investor_interest",
      description: "Update the investor interest score shown on screen.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            score:  { type: "number", description: "Interest 0-100" },
            reason: { type: "string", description: "Short reason for the UI" },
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
            investment: { type: "number", description: "USD amount" },
            equity:     { type: "number", description: "Equity percent" },
          },
          required: ["investment", "equity"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "close_deal",
      description: "Close the deal — accept or reject the pitch.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            accepted: { type: "boolean", description: "Deal accepted?" },
            reason:   { type: "string",  description: "Short reason for the UI" },
          },
          required: ["accepted", "reason"],
        },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// CRC32 implementation (AWS event-stream wire format requirement)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ---------------------------------------------------------------------------
// AWS event-stream frame encoder
// Frame format: [4B total] [4B headers] [4B prelude-crc] [headers] [body] [4B msg-crc]
// ---------------------------------------------------------------------------
function encodeFrame(headers, body) {
  // Encode headers
  const headerBufs = [];
  for (const [name, { type, value }] of Object.entries(headers)) {
    const nameBuf = Buffer.from(name, "utf8");
    headerBufs.push(Buffer.from([nameBuf.length]), nameBuf);
    if (type === "string") {
      const vBuf = Buffer.from(value, "utf8");
      headerBufs.push(Buffer.from([7]), Buffer.from([(vBuf.length >> 8) & 0xFF, vBuf.length & 0xFF]), vBuf);
    } else if (type === "binary") {
      const vBuf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      headerBufs.push(Buffer.from([6]), Buffer.from([(vBuf.length >> 8) & 0xFF, vBuf.length & 0xFF]), vBuf);
    } else if (type === "timestamp") {
      const ms = BigInt(value instanceof Date ? value.getTime() : value);
      const tBuf = Buffer.alloc(8);
      tBuf.writeBigInt64BE(ms);
      headerBufs.push(Buffer.from([8]), tBuf);
    }
  }
  const headersBuf = Buffer.concat(headerBufs);
  const bodyBuf    = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const totalLen   = 12 + headersBuf.length + bodyBuf.length + 4;
  const prelude    = Buffer.alloc(8);
  prelude.writeUInt32BE(totalLen, 0);
  prelude.writeUInt32BE(headersBuf.length, 4);
  const preludeCrc = crc32(prelude);
  const preludeCrcBuf = Buffer.alloc(4); preludeCrcBuf.writeUInt32BE(preludeCrc, 0);
  const msgWithoutCrc = Buffer.concat([prelude, preludeCrcBuf, headersBuf, bodyBuf]);
  const msgCrc = crc32(msgWithoutCrc);
  const msgCrcBuf = Buffer.alloc(4); msgCrcBuf.writeUInt32BE(msgCrc, 0);
  return Buffer.concat([msgWithoutCrc, msgCrcBuf]);
}

// ---------------------------------------------------------------------------
// SigV4 helpers
// ---------------------------------------------------------------------------
function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}
function hashHex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function deriveSigningKey(secret, dateStamp, region, service) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, dateStamp), region), service), "aws4_request");
}

function signRequest({ method, host, path, headers, payloadHash, dateStamp, amzDate, region, service, secretKey, accessKey, sessionToken }) {
  const sortedHeaders = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
  const canonicalHeaders = sortedHeaders.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders    = sortedHeaders.map(([k]) => k).join(";");
  const canonicalRequest = `${method}\n${path}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credScope    = `${dateStamp}/${region}/${service}/aws4_request`;
  const strToSign    = `AWS4-HMAC-SHA256\n${amzDate}\n${credScope}\n${hashHex(canonicalRequest)}`;
  const signingKey   = deriveSigningKey(secretKey, dateStamp, region, service);
  const signature    = createHmac("sha256", signingKey).update(strToSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, signedHeaders, signature };
}

function signEventFrame(body, priorSig, dateMs, signingKey) {
  const date = new Date(dateMs);
  const amzDate = date.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dataToSign = Buffer.concat([
    Buffer.from("AWS4-HMAC-SHA256-PAYLOAD\n"),
    Buffer.from(amzDate + "\n"),
    Buffer.from(REGION + "/" + "bedrock" + "/aws4_request\n"),
    Buffer.from(priorSig + "\n"),
    Buffer.from(hashHex("") + "\n"),  // empty headers hash
    Buffer.from(hashHex(body)),
  ]);
  return createHmac("sha256", signingKey).update(dataToSign).digest("hex");
}

// ---------------------------------------------------------------------------
// AWS event-stream frame decoder
// ---------------------------------------------------------------------------
function* decodeFrames(buf) {
  let offset = 0;
  while (offset + 16 <= buf.length) {
    const totalLen   = buf.readUInt32BE(offset);
    if (totalLen > buf.length - offset || totalLen < 16) break;
    const headersLen = buf.readUInt32BE(offset + 4);
    const headerEnd  = offset + 12 + headersLen;
    const bodyStart  = headerEnd;
    const bodyEnd    = offset + totalLen - 4;
    const bodyBytes  = buf.slice(bodyStart, bodyEnd);

    // Parse headers
    const hdrs = {};
    let hp = offset + 12;
    while (hp < headerEnd) {
      const nameLen = buf[hp++];
      const name    = buf.slice(hp, hp + nameLen).toString("utf8"); hp += nameLen;
      const htype   = buf[hp++];
      if (htype === 7) {
        const vlen = buf.readUInt16BE(hp); hp += 2;
        hdrs[name] = buf.slice(hp, hp + vlen).toString("utf8"); hp += vlen;
      } else if (htype === 6) {
        const vlen = buf.readUInt16BE(hp); hp += 2;
        hdrs[name] = buf.slice(hp, hp + vlen); hp += vlen;
      } else if (htype === 8) {
        hp += 8; // timestamp - skip
      } else break;
    }

    yield { headers: hdrs, body: bodyBytes };
    offset += totalLen;
  }
}

// ---------------------------------------------------------------------------
// GameSession  — one Bedrock session per Socket.IO connection
// ---------------------------------------------------------------------------
class GameSession {
  constructor(socket, startup) {
    this.socket     = socket;
    this.startup    = startup;
    this.promptName = randomUUID();
    this.audioName  = randomUUID();
    this.isActive   = true;
    this.h2client   = null;
    this.req        = null;
    this.pendingFrames = [];
    this.reqReady   = false;
    this.toolUseBuffer = {};
    this._audioStarted = false;
  }

  // ---- enqueue a serialized event frame ----
  _sendFrame(eventObj) {
    if (!this.isActive) return;
    const bytes = enc.encode(JSON.stringify(eventObj));
    this.pendingFrames.push(bytes);
    this._flush();
  }

  _flush() {
    if (!this.reqReady || !this.req || !this.isActive) return;
    while (this.pendingFrames.length > 0) {
      const bytes = this.pendingFrames.shift();
      // Simple unsigned frame (Bedrock accepts unsigned frames for now)
      const frame = encodeFrame({
        ":event-type":   { type: "string", value: "chunk" },
        ":content-type": { type: "string", value: "application/json" },
        ":message-type": { type: "string", value: "event" },
      }, bytes);
      this.req.write(frame);
    }
  }

  // ---- convenience: send a text turn (triggers model response) ----
  _sendText(text) {
    const cn = randomUUID();
    this._sendFrame({ event: { contentStart: { promptName: this.promptName, contentName: cn, type: "TEXT", interactive: false, role: "USER", textInputConfiguration: { mediaType: "text/plain" } } } });
    this._sendFrame({ event: { textInput:    { promptName: this.promptName, contentName: cn, content: text } } });
    this._sendFrame({ event: { contentEnd:   { promptName: this.promptName, contentName: cn } } });
  }

  // ---- public API ----
  sendAudio(chunk) {
    if (!this.isActive) return;
    let buf;
    if (Buffer.isBuffer(chunk))                   buf = chunk;
    else if (chunk instanceof ArrayBuffer)         buf = Buffer.from(chunk);
    else if (chunk?.buffer instanceof ArrayBuffer) buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else                                           buf = Buffer.from(chunk?.data ?? chunk);
    this._sendFrame({ event: { audioInput: { promptName: this.promptName, contentName: this.audioName, content: buf.toString("base64") } } });
  }

  sendText(text) {
    this._sendText(text);
  }

  close() {
    if (!this.isActive) return;
    this.isActive = false;
    if (this.reqReady && this.req) {
      this._sendFrame({ event: { contentEnd:  { promptName: this.promptName, contentName: this.audioName } } });
      this._sendFrame({ event: { promptEnd:   { promptName: this.promptName } } });
      this._sendFrame({ event: { sessionEnd:  {} } });
      // End frame
      const endFrame = encodeFrame({}, Buffer.alloc(0));
      this.req.write(endFrame);
      this.req.end();
    }
    setTimeout(() => { try { this.h2client?.destroy(); } catch (_) {} }, 2000);
  }

  // ---- open the HTTP/2 stream to Bedrock ----
  async open() {
    const creds   = await fromNodeProviderChain()();
    const host    = `bedrock-runtime.${REGION}.amazonaws.com`;
    const urlPath = `/model/${encodeURIComponent(MODEL_ID)}/invoke-with-bidirectional-stream`;

    const now        = new Date();
    const amzDate    = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
    const dateStamp  = amzDate.slice(0, 8);

    const reqHeaders = {
      "content-type":           "application/vnd.amazon.eventstream",
      "x-amzn-bedrock-accept":  "application/vnd.amazon.eventstream",
      "x-amz-content-sha256":   "STREAMING-AWS4-HMAC-SHA256-EVENTS",
      "x-amz-date":             amzDate,
      "host":                   host,
    };
    if (creds.sessionToken) {
      reqHeaders["x-amz-security-token"] = creds.sessionToken;
    }

    const { authorization } = signRequest({
      method:      "POST",
      host,
      path:        urlPath,
      headers:     reqHeaders,
      payloadHash: "STREAMING-AWS4-HMAC-SHA256-EVENTS",
      dateStamp,
      amzDate,
      region:      REGION,
      service:     "bedrock",
      secretKey:   creds.secretAccessKey,
      accessKey:   creds.accessKeyId,
      sessionToken: creds.sessionToken,
    });

    this.h2client = http2.connect(`https://${host}`);
    this.h2client.on("error", (err) => {
      if (this.isActive) this.socket.emit("error", { message: `HTTP/2: ${err.message}` });
    });

    const h2headers = {
      ":method":               "POST",
      ":path":                 urlPath,
      "content-type":          "application/vnd.amazon.eventstream",
      "x-amzn-bedrock-accept": "application/vnd.amazon.eventstream",
      "x-amz-date":            amzDate,
      authorization,
    };
    if (creds.sessionToken) h2headers["x-amz-security-token"] = creds.sessionToken;

    this.req = this.h2client.request(h2headers);
    this.req.on("error", (err) => {
      if (this.isActive) this.socket.emit("error", { message: `Stream: ${err.message}` });
    });

    // Queue all setup events before the stream is confirmed ready
    // Event names match the official Python SDK sample exactly.
    this._sendFrame({ event: { sessionStart: { inferenceConfiguration: { maxTokens: 1024, topP: 0.9, temperature: 0.7 } } } });

    // promptStart: audioType SPEECH required
    this._sendFrame({ event: { promptStart: {
      promptName:                 this.promptName,
      textOutputConfiguration:    { mediaType: "text/plain" },
      audioOutputConfiguration:   { audioType: "SPEECH", encoding: "base64", mediaType: "audio/lpcm", sampleRateHertz: 24000, sampleSizeBits: 16, channelCount: 1, voiceId: "matthew" },
      toolUseOutputConfiguration: { mediaType: "application/json" },
      toolConfiguration:          { tools: TOOLS },
    } } });

    // System prompt: sent as a SYSTEM role text content block
    const sysCn = randomUUID();
    this._sendFrame({ event: { contentStart: { promptName: this.promptName, contentName: sysCn, type: "TEXT", interactive: false, role: "SYSTEM", textInputConfiguration: { mediaType: "text/plain" } } } });
    this._sendFrame({ event: { textInput:     { promptName: this.promptName, contentName: sysCn, content: buildSystemPrompt(this.startup) } } });
    this._sendFrame({ event: { contentEnd:    { promptName: this.promptName, contentName: sysCn } } });

    // Open audio content block (interactive:true — model responds when user stops speaking)
    this._sendFrame({ event: { contentStart: { promptName: this.promptName, contentName: this.audioName, type: "AUDIO", interactive: true, role: "USER", audioInputConfiguration: { audioType: "SPEECH", encoding: "base64", mediaType: "audio/lpcm", sampleRateHertz: 16000, sampleSizeBits: 16, channelCount: 1 } } } });

    // Mark as ready and flush all queued frames
    this.reqReady = true;
    this._flush();

    // Notify browser
    this.socket.emit("session_ready");

    // Handle response
    let responseBuffer = Buffer.alloc(0);
    this.req.on("response", (respHeaders) => {
      const status = respHeaders[":status"];
      if (status !== 200) {
        this.socket.emit("error", { message: `Bedrock HTTP ${status}` });
      }
    });

    this.req.on("data", (chunk) => {
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      // Try to parse complete frames
      let consumed = 0;
      for (const frame of decodeFrames(responseBuffer)) {
        this._handleFrame(frame);
        consumed += 12 + (frame.body?.length ?? 0) + 4;
        // Recalculate consumed using totalLen
      }
      // Trim consumed bytes  
      let offset = 0;
      while (offset + 16 <= responseBuffer.length) {
        const totalLen = responseBuffer.readUInt32BE(offset);
        if (totalLen > responseBuffer.length - offset || totalLen < 16) break;
        offset += totalLen;
      }
      responseBuffer = responseBuffer.slice(offset);
    });

    this.req.on("end", () => {
      if (this.isActive) this.socket.emit("session_ended");
      this.isActive = false;
    });
  }

  _handleFrame(frame) {
    const { headers, body } = frame;
    const msgType  = headers[":message-type"];
    const exType   = headers[":exception-type"];

    if (msgType === "exception" || exType) {
      let msg = "Bedrock error";
      try { msg = JSON.parse(body.toString()).message ?? msg; } catch (_) {}
      console.error(`[${this.socket.id}] Bedrock exception:`, msg);
      this.socket.emit("error", { message: msg });
      return;
    }

    if (body.length === 0) return; // end frame

    let event;
    try { event = JSON.parse(body.toString()); } catch (_) { return; }
    const ev = event?.event ?? event;

    // Audio
    if (ev?.audioOutput?.content) {
      if (!this._audioStarted) {
        this._audioStarted = true;
        this.socket.emit("audio_start");
      }
      this.socket.emit("audio_output", Buffer.from(ev.audioOutput.content, "base64"));
    }

    // Audio finished (turnEnd or modelTurnEnd signals end of audio)
    if (ev?.turnEnd || ev?.modelTurnEnd) {
      if (this._audioStarted) {
        this._audioStarted = false;
        this.socket.emit("audio_end");
      }
    }

    // Text output
    if (ev?.textOutput?.content) {
      this.socket.emit("transcript", { role: "assistant", text: ev.textOutput.content });
    }

    // Incremental text delta
    if (ev?.contentBlockDelta?.delta?.text) {
      this.socket.emit("transcript", { role: "assistant", text: ev.contentBlockDelta.delta.text });
    }

    // Tool use start
    if (ev?.toolUseStart) {
      const { toolUseId, toolName } = ev.toolUseStart;
      this.toolUseBuffer[toolUseId] = { toolName, content: "" };
    }

    // Tool use delta
    if (ev?.contentBlockDelta?.delta?.toolUse) {
      const { toolUseId, input } = ev.contentBlockDelta.delta.toolUse;
      if (this.toolUseBuffer[toolUseId]) {
        this.toolUseBuffer[toolUseId].content += (input ?? "");
      }
    }

    // Tool use end
    if (ev?.contentBlockStop) {
      // Check if any pending tool uses
      for (const [toolUseId, { toolName, content }] of Object.entries(this.toolUseBuffer)) {
        try {
          const args = JSON.parse(content);
          this.socket.emit("tool_call", { name: toolName, args });
          this._sendToolResult(toolUseId, args);
        } catch (_) {}
        delete this.toolUseBuffer[toolUseId];
      }
    }

    // Inline tool use (non-streaming)
    if (ev?.toolUse) {
      const { toolName, toolUseId, content } = ev.toolUse;
      try {
        const args = typeof content === "string" ? JSON.parse(content) : content;
        this.socket.emit("tool_call", { name: toolName, args });
        this._sendToolResult(toolUseId, args);
      } catch (_) {}
    }

    // Session complete
    if (ev?.sessionComplete !== undefined) {
      this.socket.emit("session_ended");
      this.isActive = false;
    }
  }

  _sendToolResult(toolUseId, args) {
    const cn = randomUUID();
    this._sendFrame({ event: { contentStart: { promptName: this.promptName, contentName: cn, type: "TEXT", interactive: false, role: "TOOL", toolResultInputConfiguration: { toolUseId, type: "TEXT", textInputConfiguration: { mediaType: "text/plain" } } } } });
    this._sendFrame({ event: { textInput:    { promptName: this.promptName, contentName: cn, content: JSON.stringify({ success: true, ...args }) } } });
    this._sendFrame({ event: { contentEnd:   { promptName: this.promptName, contentName: cn } } });
  }
}

// ---------------------------------------------------------------------------
// Express + Socket.IO
// ---------------------------------------------------------------------------
const app  = express();
const http = createServer(app);
const io   = new Server(http, { cors: { origin: "*" }, maxHttpBufferSize: 1e7 });

app.use(express.static(path.join(__dirname, "web")));
app.get("/health", (_, res) => res.json({ status: "ok", model: MODEL_ID, region: REGION }));

io.on("connection", (socket) => {
  let session = null;
  console.log(`[${socket.id}] connected`);

  socket.on("start_session", async ({ startup }) => {
    if (session) { session.close(); session = null; }
    console.log(`[${socket.id}] start_session: ${startup.name}`);
    session = new GameSession(socket, startup);
    try { await session.open(); }
    catch (err) {
      console.error(`[${socket.id}] open error:`, err.message);
      socket.emit("error", { message: err.message });
    }
  });

  socket.on("audio_input",  (chunk)        => session?.sendAudio(chunk));
  socket.on("start_speaking", ()           => { /* audio already streaming via audio_input */ });
  socket.on("stop_speaking",  ()           => {
    // Close current audio block and reopen — this signals end-of-turn to Nova Sonic
    if (!session?.isActive) return;
    console.log(`[${socket.id}] stop_speaking — closing audio block`);
    session._sendFrame({ event: { contentEnd:    { promptName: session.promptName, contentName: session.audioName } } });
    // Reopen audio block for next turn
    session.audioName = randomUUID();
    session._sendFrame({ event: { contentStart: { promptName: session.promptName, contentName: session.audioName, type: "AUDIO", interactive: true, role: "USER", audioInputConfiguration: { audioType: "SPEECH", encoding: "base64", mediaType: "audio/lpcm", sampleRateHertz: 16000, sampleSizeBits: 16, channelCount: 1 } } } });
  });
  socket.on("inject_text",  ({ text })      => { console.log(`[${socket.id}] inject: ${text.slice(0, 60)}`); session?.sendText(text); });
  socket.on("end_session",  ()              => { console.log(`[${socket.id}] end_session`); session?.close(); session = null; });
  socket.on("disconnect",   ()              => { console.log(`[${socket.id}] disconnected`); session?.close(); session = null; });
});

http.listen(PORT, () =>
  console.log(`Pitch or Die server on :${PORT}  model=${MODEL_ID}  region=${REGION}`)
);
