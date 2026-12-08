# Architecture

## Flow

1. Player opens the app. The browser picks a random startup idea and sends it to the backend when the round starts.
2. While the player holds the speak button, the browser streams microphone audio to the backend over WebSocket.
3. The backend opens a bidirectional stream to Nova 2.5 Sonic on Amazon Bedrock and relays audio both ways.
4. The model replies in speech and calls tools to change game state.
5. Application code runs the 60 second timer and injects a crisis message into the conversation when the audience presses the button or at the halfway mark.
6. The UI renders timer, current offer, investor interest and the latest tool results.

## Tools

| Tool | Arguments | Effect |
| --- | --- | --- |
| update_investor_interest | score (0-100), reason | Updates the interest meter |
| make_offer | investment, equity | Updates the current offer |
| close_deal | accepted, reason | Ends the round |

## Out of scope

Database, RAG, multiple agents, accounts, persistence.

## Turn handling

Nova Sonic ends a user turn when it detects silence in the audio stream. The backend sends 1.5 seconds of silence when the player releases the button or after a typed message, and a silence heartbeat while idle. See the README for details.
