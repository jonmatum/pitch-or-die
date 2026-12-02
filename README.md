# Pitch or Die: The Impossible Startup

One ridiculous idea. One ruthless investor. Sixty seconds to become a millionaire.

A real-time voice game built for the AWS re:Invent 2026 Builder Hackathon. The player pitches a randomly generated, absurd startup to an AI investor. Midway through the negotiation, the audience (or a judge) triggers a market crisis, and the player must pivot on the spot or lose the funding.

**Live demo:** https://dpf6c76babhxc.cloudfront.net

---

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
| Barge-in handling | Player can interrupt and challenge the investor |
| Tool calling | Update valuation, offers and game state |
| Context retention | Negotiation adapts to earlier arguments |

## Architecture

The stack is fully serverless. No backend exists unless a game session is active.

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

**Mode detection:** `main.js` probes `/health` at boot. If the ECS server responds, the game runs on Nova 2.5 Sonic (voice + tools). If not, it falls back to the scripted mock investor so the demo always works.

## Generating screenshots

Screenshots are generated automatically with Playwright against the live site:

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
cp .env.example .env   # edit AWS_REGION and NOVA_SONIC_MODEL_ID

# 3. Start the server (serves the frontend too)
npm start
# open http://localhost:3000
```

AWS credentials must be available via the default provider chain. The server needs `bedrock:InvokeModelWithBidirectionalStream` on `amazon.nova-2-5-sonic`.

## Documentation

- [Game design](docs/game-design.md): rules, roles, tool schemas
- [Architecture](docs/architecture.md): data flow and components
- [Setup](docs/setup.md): AWS prerequisites, configuration, IAM, live deployment URL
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
| Live URL | https://dpf6c76babhxc.cloudfront.net |
| Submission | Project page on Builder Center with public repo link |

## License

MIT. See [LICENSE](LICENSE).
