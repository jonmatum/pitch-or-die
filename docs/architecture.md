# Architecture

## Flow

1. Player opens the app. The server picks a random startup idea.
2. The browser streams microphone audio to the backend over WebSocket.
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

## First risk to verify

Reliable bidirectional audio streaming with barge-in. Validate with the AWS sample before building UI.
