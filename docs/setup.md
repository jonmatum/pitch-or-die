# Setup

The application code is not in the repository yet. This page lists the prerequisites so that anyone can prepare an environment before the code lands.

## Prerequisites

- An AWS account you control, with billing enabled.
- Access to Amazon Bedrock in a Region where Amazon Nova 2.5 Sonic is available. Check the [model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-5-sonic.html) for the current Region list and model ID.
- Model access enabled for Nova 2.5 Sonic in the Bedrock console.
- AWS credentials available to the backend through the default credential chain (environment variables, a profile, or an IAM role). Never commit credentials.
- A laptop with a microphone, speakers or headphones, and a current browser. Headphones avoid echo feeding back into the model.

## Configuration

Copy `.env.example` to `.env` and fill in the values. `.env` is ignored by git.

| Variable | Description |
| --- | --- |
| AWS_REGION | Region where Nova 2.5 Sonic is enabled |
| NOVA_SONIC_MODEL_ID | Bedrock model ID, taken from the model card |
| ROUND_SECONDS | Length of a round, default 60 |
| CRISIS_AT_SECONDS | Elapsed second at which an automatic crisis fires, default 30 |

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

## Live deployment

The app is deployed at: https://dpf6c76babhxc.cloudfront.net

Stack outputs:
- CloudFront distribution: EIW53AI9V39Z6
- Cognito Identity Pool: us-east-1:1d15c6a0-b8d7-4d43-ada0-8a3e8de0f810
- Region: us-east-1
