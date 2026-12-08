# AWS OIDC role setup for GitHub Actions

The deploy pipeline uses GitHub's OIDC provider to assume an IAM role instead of
storing long-lived AWS keys in GitHub secrets. Run these commands once from your
personal AWS account before the first deploy.

## 1. Create the GitHub OIDC provider (one per account, idempotent)

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1
```

If the provider already exists the command returns an error you can ignore.

## 2. Create the deploy IAM role

Replace `YOUR_GITHUB_USERNAME` with your GitHub username.

```bash
GITHUB_USER=jonmatum
REPO=pitch-or-die
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGION=$(aws configure get region)

TRUST=$(cat <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:${GITHUB_USER}/${REPO}:*"
        }
      }
    }
  ]
}
EOF
)

aws iam create-role \
  --role-name PitchOrDieGitHubDeploy \
  --assume-role-policy-document "$TRUST" \
  --description "GitHub Actions OIDC deploy role for pitch-or-die" \
  --max-session-duration 3600
```

## 3. Attach the required policies

The CDK deploy needs:
- CloudFormation full access (to create/update the stack)
- S3 full access (bucket and deployment)
- CloudFront full access (distribution and invalidation)
- ECS, ECR, EC2 and Elastic Load Balancing (Fargate service, ALB, VPC)
- AWS WAF, Secrets Manager and Budgets (security controls)
- IAM create/update (task role)
- CDK bootstrap bucket read/write

For a hackathon, `AdministratorAccess` is fastest. For production, scope it down.

```bash
aws iam attach-role-policy \
  --role-name PitchOrDieGitHubDeploy \
  --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
```

## 4. Store the role ARN as a GitHub secret

```bash
ROLE_ARN=$(aws iam get-role --role-name PitchOrDieGitHubDeploy --query Role.Arn --output text)
echo "Role ARN: $ROLE_ARN"

gh secret set AWS_DEPLOY_ROLE_ARN --body "$ROLE_ARN" --repo ${GITHUB_USER}/${REPO}
gh secret set AWS_REGION --body "$REGION" --repo ${GITHUB_USER}/${REPO}
```

## 5. Verify

Push any commit to main. The deploy job will configure credentials via OIDC,
run `cdk bootstrap`, and deploy the stack. The site URL prints in the job summary.
