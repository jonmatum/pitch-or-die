# Setup

This page lists the prerequisites for running Pitch or Die locally and in AWS.

## Prerequisites

- An AWS account you control, with billing enabled.
- Access to Amazon Bedrock in a Region where Amazon Nova 2.5 Sonic is available. Check the [model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-5-sonic.html) for the current Region list and model ID.
- Model access enabled for Nova 2.5 Sonic in the Bedrock console.
- AWS credentials available to the backend through the default credential chain (environment variables, a profile, or an IAM role). Never commit credentials.
- A laptop with a microphone, speakers or headphones, and a current browser. Headphones avoid echo feeding back into the model.

## Configuration

Copy `server/.env.example` to `server/.env` and fill in the values. `.env` is ignored by git.

| Variable | Description |
| --- | --- |
| AWS_REGION | Region where Nova 2.5 Sonic is enabled |
| NOVA_SONIC_MODEL_ID | Bedrock model ID, taken from the model card |
| PORT | HTTP port, default 3000 |
| MAX_SESSIONS | Maximum concurrent Bedrock sessions, default 10 |
| SESSION_MAX_MS | Hard cap on one session in milliseconds, default 180000 |
| DEBUG_EVENTS | Set to 1 to log every Bedrock output event |

Round length and crisis timing are constants in `web/js/data.js`.

## Minimum IAM permissions

The backend only needs to invoke the model with bidirectional streaming:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithBidirectionalStream"],
      "Resource": "*"
    }
  ]
}
```

Scope `Resource` to the model ARN once the model ID is known.

## Verify audio streaming first

The largest technical risk is reliable bidirectional audio with barge-in. Before building the game, run the AWS [speech-to-speech examples](https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-code-examples.html) and confirm you can hold a spoken conversation and interrupt the model.

## Deploying to AWS

```bash
cd infra && npm ci
npx cdk bootstrap          # once per account and region
ALERT_EMAIL=you@example.com npx cdk deploy PitchOrDieStack
```

`ALERT_EMAIL` is optional. When set, the stack creates a monthly cost budget (default 25 USD, override with `-c budgetUsd=50`) that emails you at 80 percent of actual spend and when the forecast passes 100 percent. In GitHub Actions, set the repository variable `ALERT_EMAIL` to keep the budget across deploys.

The stack deploys to us-east-1. For another region, set the CloudFront origin-facing prefix list ID for that region in `infra/src/stack.ts`.

The deploy prints `SiteUrl`, the CloudFront URL of the game.

## Security controls

| Control | What it does |
| --- | --- |
| CloudFront origin lock | The ALB accepts port 80 only from the CloudFront origin-facing prefix list, and only requests with the secret `X-Origin-Verify` header (stored in Secrets Manager). Everything else gets 403. |
| AWS WAF | Blocks IPs above 100 socket connections or 2000 requests per 5 minutes, plus the AWS IP reputation list. |
| No browser credentials | The browser never receives AWS credentials. Only the Fargate task role can call Bedrock, on the one model ARN. |
| Origin check | The socket server accepts browser connections only from the page's own host. |
| Session limits | 10 concurrent sessions, 5 per client IP, 180 seconds each. |
| Budget alert | Optional email alert, see above. |
