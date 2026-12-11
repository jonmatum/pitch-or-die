# Pitch or Die: The Impossible Startup

[![Winner: re:Invent 2026 Attendee Hackathon](https://img.shields.io/badge/re%3AInvent%202026%20Hackathon-Winner-FF9900?style=for-the-badge&logo=amazonwebservices&logoColor=white&labelColor=232F3E)](https://builder.aws.com/build/hackathons/627bf42b-70a1-3bee-acee-e74812dce512?tab=winners)

One ridiculous idea. One ruthless investor. Sixty seconds to become a millionaire.

A real-time voice game built for the AWS re:Invent 2026 Builder Hackathon. The player pitches a randomly generated, absurd startup to an AI investor. Midway through the negotiation, the audience (or a judge) triggers a market crisis, and the player must pivot on the spot or lose the funding.

**Live demo:** ~~https://dpf6c76babhxc.cloudfront.net~~ (offline: the hackathon environment has been torn down. See [Setup](docs/setup.md) to deploy your own.)

**Static demo (illustration only):** https://jonmatum.github.io/pitch-or-die/ runs the frontend in demo mode on GitHub Pages. The investor is scripted, and no AI model, voice streaming or AWS backend is involved.

---

## Winner

Pitch or Die was one of the three winners of the [re:Invent Attendee Hackathon: Prompt and Circumstance](https://builder.aws.com/build/hackathons/627bf42b-70a1-3bee-acee-e74812dce512?tab=winners) (December 1, 2026, 50 participants).

[![Builder Center winners page showing Pitch or Die among the winners](docs/awards/hackathon-winner.png)](https://builder.aws.com/build/hackathons/627bf42b-70a1-3bee-acee-e74812dce512?tab=winners)

## Screenshots

### Title screen

![Title screen — INSERT COIN overlay with game rules](docs/screenshots/01-title-screen.png)

### Active negotiation

![Active game — $560,000 offer on the table, investor says "Now we are talking. Tell me about the money." Tool calls visible in the terminal panel.](docs/screenshots/02-game-active.png)

The tool-call panel on the right shows the model's live reasoning: `update_investor_interest(56, "Solid argument.")` followed by `make_offer(560000, 25)`. That is the model acting as the game engine, not just a voice layer.

### Market crisis

![Crisis moment — BREAKING NEWS banner fires, offer drops, investor goes angry, tool log shows the interest score drop](docs/screenshots/03-crisis-moment.png)

The audience (or a judge) presses **TRIGGER CRISIS**. The screen flashes red, a breaking-news banner fires, the investor's offer drops, and the player has seconds to pivot.

---

## Example round

```
STARTUP:   Uber for Ghosts - transportation for the afterlife
TIME:      00:24
OFFER:     $350,000
INVESTOR:  "Interesting, but how exactly do you charge someone who is already dead?"

BREAKING NEWS - MARKET CRISIS
Ghosts have discovered teleportation. Your business model is now obsolete.
Your move, founder.
```

## Game mechanics

- Impossible startups: randomly generated ideas such as Airbnb for mosquitoes, dating apps for robots, or cloud computing powered by hamsters.
- Dynamic negotiation: the investor changes its valuation and offers based on the player's arguments.
- Audience sabotage: someone presses a button to inject an unexpected market crisis.
- Live pivot: the player adapts the business model and convinces the investor not to withdraw funding.

## Why Amazon Nova 2.5 Sonic

The model is the game engine, not only a voice layer.

| Model capability | Use in the game |
| --- | --- |
| Native speech-to-speech | Natural investor negotiation |
| Bidirectional streaming | Real-time conversation |
| Barge-in handling | The server forwards the model's interrupt signal and the browser drops queued investor audio |
| Tool calling | Update valuation, offers and game state |
| Context retention | Negotiation adapts to earlier arguments |

## Architecture

The frontend is static (S3 and CloudFront). A single Fargate task runs the Node.js backend, which holds one Bedrock stream per player.

```mermaid
flowchart TD
    subgraph Client["Browser"]
        UI["Game UI\ntimer - offer - interest meter\ncrisis button - captions"]
        Mic["Microphone capture\n16 kHz PCM"]
        Speaker["Audio playback\n24 kHz PCM"]
        SIO["Socket.IO client\ninvestor-sonic.js"]
    end

    subgraph AWS["AWS (serverless)"]
        CF["CloudFront\nHTTPS - OAC - TLS 1.2+\nsecurity headers\n/socket.io/* and /health to ALB"]
        S3["S3\nprivate - versioned\naccess logging"]
        ALB["Application Load Balancer"]

        subgraph ECS["ECS Fargate (Node.js server)"]
            Server["server.js\nSocket.IO + Express\n/health endpoint"]
        end

        Bedrock["Amazon Bedrock\nNova 2.5 Sonic\namazon.nova-2-5-sonic"]
        TaskRole["Fargate Task Role\nbedrock:InvokeModelWithBidirectionalStream\non exact model ARN only"]
    end

    Player["Player"] -->|speaks| Mic
    Audience["Audience"] -->|presses crisis button| UI

    CF -->|static files| S3
    CF -->|/socket.io/*| ALB
    CF -->|/health| ALB
    ALB --> Server

    Mic --> SIO
    SIO -->|WebSocket| CF
    Server -->|SigV4 HTTP/2\nbidirectional stream| Bedrock
    Bedrock -->|audio chunks + tool calls| Server
    Server -->|audio_output event| SIO
    Server -->|tool_call event| SIO
    SIO --> Speaker
    SIO -->|applyTool| UI

    TaskRole -.->|assumed by| ECS

    style Client fill:#1b2740,stroke:#ff9900,color:#f5f1e6
    style AWS fill:#0b1020,stroke:#35c8ff,color:#f5f1e6
    style ECS fill:#161e2b,stroke:#ff9900,color:#f5f1e6
    style Bedrock fill:#232f3e,stroke:#39ff88,color:#f5f1e6
    style TaskRole fill:#232f3e,stroke:#ffd400,color:#f5f1e6
```

Application code owns the timer and crisis events. The model calls three tools which update game state in real time:

```
update_investor_interest(score, reason)
make_offer(investment, equity)
close_deal(accepted, reason)
```

**Mode detection:** `main.js` probes `/health` at boot and expects `{"status":"ok"}`. If the backend answers, the game runs on Nova 2.5 Sonic (voice + tools). If not, or if a live session fails mid-round, it falls back to the scripted mock investor so the demo always works.

## How a voice turn works

The player holds the speak button (or SPACE) and talks. Release ends the turn.

1. The browser captures the microphone while the button is held and sends 16 kHz, 16-bit PCM chunks over Socket.IO.
2. The server forwards them to Bedrock as `audioInput` events.
3. On release the server sends 1.5 seconds of silence and closes the audio block. Nova Sonic detects the end of a turn from silence in the stream; closing the block alone does not make it answer.
4. The model calls the game tools (`update_investor_interest`, `make_offer`, `close_deal`) and then speaks. The server returns each tool result after the tool block ends, as the AWS samples do.
5. Investor audio (24 kHz PCM) is scheduled back to back in the browser. Captions come from the model's speculative text.

Typed pitches and the crisis message are sent as interactive text turns, followed by the same silence burst. The server also sends a silence heartbeat every 3 seconds while idle, because Bedrock aborts a stream that receives no audio for about 55 seconds.

The Socket.IO client is loaded from the backend (`/socket.io/socket.io.js`), not from a CDN. The minified ESM build on cdn.socket.io mangles the binary placeholder key and silently breaks all audio.

## Server guard rails

The socket endpoint has no login, and each session calls a paid model. The server limits exposure with:

| Setting | Default | Purpose |
| --- | --- | --- |
| `MAX_SESSIONS` | 10 | Concurrent Bedrock sessions per task |
| `SESSION_MAX_MS` | 180000 | Hard cap on one session |
| `MAX_SESSIONS_PER_IP` | 5 | Concurrent sessions per client address |
| `ALLOWED_ORIGINS` | none | Extra browser origins allowed to connect, comma-separated |

The socket accepts browser connections only from the page's own host. The server also validates every socket payload, caps text at 500 characters and audio chunks at 64 KB, and closes sessions cleanly on SIGTERM. The AWS side adds a CloudFront-only load balancer, WAF rate limits and an optional budget alert. See [Security](SECURITY.md).

## Generating screenshots

Screenshots are generated with Playwright. The default URL points to the original deployment, which is now offline, so pass `--url` for your own deployment or a local server:

```bash
python3 scripts/screenshot.py
# or against a local server:
python3 scripts/screenshot.py --url http://localhost:3000 --out docs/screenshots
```

Requires `playwright` (`pip install playwright && playwright install chromium`).

## Running locally

```bash
# 1. Install server dependencies
cd server && npm install

# 2. Set environment variables
cp .env.example .env   # edit AWS_REGION and NOVA_SONIC_MODEL_ID if needed

# 3. Start the server (serves the frontend too)
npm start
# open http://localhost:3000
```

AWS credentials must be available via the default provider chain. The server needs `bedrock:InvokeModel` and `bedrock:InvokeModelWithBidirectionalStream` on `amazon.nova-2-5-sonic`; Bedrock checks both. Set `DEBUG_EVENTS=1` to log every model event.

Push-to-talk needs microphone permission. Without voice, type a pitch and press Enter.

## Deploy to your own AWS account

Prerequisites: Node 20 or newer, Docker (CDK builds the server image), AWS credentials for the target account, and Nova 2.5 Sonic available to your account in us-east-1 (check the Bedrock console under Model access).

```bash
cd infra && npm ci
npx cdk bootstrap                                   # once per account and region
ALERT_EMAIL=you@example.com npx cdk deploy PitchOrDieStack
```

`ALERT_EMAIL` is optional and enables a monthly cost alert. The deploy prints `SiteUrl`; open it, hold SPACE and pitch.

The stack is meant for us-east-1. Other regions need the CloudFront origin-facing prefix list ID set in `infra/src/stack.ts`, and a region where the model is available.

Cost: the stack runs continuously, mostly the load balancer, one small Fargate task and WAF, roughly 30 to 50 USD a month before any model usage. To stop paying, run `npx cdk destroy`. The two S3 buckets are retained on destroy; empty and delete them by hand before deploying again, because their names are fixed per account.

To deploy from GitHub Actions instead, follow [OIDC setup](docs/oidc-setup.md). The screenshots workflow and `scripts/screenshot.py` default to the original demo URL; pass your own `SiteUrl` when you run them.

## Documentation

- [Game design](docs/game-design.md): rules, roles, tool schemas
- [Architecture](docs/architecture.md): data flow and components
- [Setup](docs/setup.md): AWS prerequisites, configuration, IAM, deployment
- [OIDC setup](docs/oidc-setup.md): GitHub Actions deploy role creation
- [Submission checklist](docs/submission.md): Builder Center requirements and demo script
- [Design system](DESIGN.md): retro arcade look, colors, components, sound
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md)

## References

- [AWS speech-to-speech code examples](https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-code-examples.html)
- [Nova 2.5 Sonic model documentation](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-5-sonic.html)

## Hackathon metadata

| Field | Value |
| --- | --- |
| Event | AWS re:Invent 2026 Builder Hackathon |
| Location | Caesars Forum, Content Hub, Forum 118-125, Builder Loft (Las Vegas) |
| Platform | Amazon Bedrock |
| Model | Amazon Nova 2.5 Sonic |
| Result | [Winner](https://builder.aws.com/build/hackathons/627bf42b-70a1-3bee-acee-e74812dce512?tab=winners) |
| Live URL | ~~https://dpf6c76babhxc.cloudfront.net~~ (offline, environment torn down) |
| Submission | Project page on Builder Center with public repo link |

## License

MIT. See [LICENSE](LICENSE).
