/**
 * PitchOrDieStack
 *
 * Architecture (AWS Well-Architected – Security, Reliability, Cost pillars):
 *
 *   Browser  -->  CloudFront (HTTPS, OAC)  -->  S3 (private, versioned)
 *       |
 *       v
 *   Cognito Identity Pool  (unauthenticated identity, scoped IAM role)
 *       |
 *       v
 *   Direct SigV4-signed WebSocket  -->  Amazon Bedrock  -->  Nova 2.5 Sonic
 *
 * No backend server. No EC2. No containers. Zero cost at idle.
 *
 * Security controls:
 *   - S3 bucket is private; CloudFront uses Origin Access Control (OAC).
 *   - CloudFront enforces TLS 1.2+, adds security headers via Response Headers Policy.
 *   - Cognito Identity Pool issues temporary STS credentials (15-minute TTL by default).
 *   - IAM role for unauthenticated identities allows only bedrock:InvokeModelWithBidirectionalStream
 *     on the specific Nova 2.5 Sonic model ARN, nothing else.
 *   - S3 access logging and CloudFront access logging are enabled.
 *   - Bucket versioning is enabled for rollback.
 *   - Removal policy is RETAIN for the bucket (protects against accidental stack deletion).
 */

import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as path from "path";

/** Nova 2.5 Sonic model ID – update if AWS changes the identifier. */
const NOVA_SONIC_MODEL_ID = "amazon.nova-2-5-sonic";

export class PitchOrDieStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    // -------------------------------------------------------------------------
    // S3: access log bucket (no logging on itself, versioning off, auto-delete ok)
    // -------------------------------------------------------------------------
    const logBucket = new s3.Bucket(this, "LogBucket", {
      bucketName: `pitch-or-die-logs-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED, // required for ACL-based log delivery
    });

    // -------------------------------------------------------------------------
    // S3: frontend bucket (private, versioned, SSL-only)
    // -------------------------------------------------------------------------
    const siteBucket = new s3.Bucket(this, "SiteBucket", {
      bucketName: `pitch-or-die-site-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      serverAccessLogsBucket: logBucket,
      serverAccessLogsPrefix: "s3/",
    });

    // -------------------------------------------------------------------------
    // CloudFront: Origin Access Control (OAC) – successor to OAI
    // -------------------------------------------------------------------------
    const oac = new cloudfront.S3OriginAccessControl(this, "OAC", {
      description: "OAC for Pitch or Die site bucket",
    });

    // Security headers response policy
    const headersPolicy = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      responseHeadersPolicyName: "PitchOrDieSecurityHeaders",
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.days(365),
          includeSubdomains: true,
          preload: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: {
          frameOption: cloudfront.HeadersFrameOption.DENY,
          override: true,
        },
        xssProtection: { protection: true, modeBlock: true, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        contentSecurityPolicy: {
          // Allows: self, Google Fonts, AWS Bedrock streaming endpoint, Web Audio
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com",
            "connect-src 'self' https://*.amazonaws.com wss://*.amazonaws.com",
            "media-src 'self' blob:",
          ].join("; "),
          override: true,
        },
      },
    });

    // CloudFront distribution
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      defaultRootObject: "index.html",
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket, { originAccessControl: oac }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headersPolicy,
      },
      errorResponses: [
        // SPA fallback: 403/404 from S3 serves index.html
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" },
      ],
      enableLogging: true,
      logBucket: logBucket,
      logFilePrefix: "cloudfront/",
      comment: "Pitch or Die – re:Invent 2026 hackathon",
    });

    // -------------------------------------------------------------------------
    // Cognito Identity Pool: unauthenticated access with minimal IAM role
    // The browser calls GetCredentialsForIdentity, receives temporary STS creds
    // scoped to bedrock:InvokeModelWithBidirectionalStream only.
    // -------------------------------------------------------------------------
    const identityPool = new cognito.CfnIdentityPool(this, "IdentityPool", {
      identityPoolName: "PitchOrDieIdentityPool",
      allowUnauthenticatedIdentities: true, // public game, no login required
    });

    // Model ARN scoped to this account and region
    const novaModelArn = this.formatArn({
      service: "bedrock",
      resource: "foundation-model",
      resourceName: NOVA_SONIC_MODEL_ID,
      arnFormat: cdk.ArnFormat.SLASH_RESOURCE_NAME,
    });

    // IAM role for unauthenticated Cognito identities: Bedrock only, nothing else
    const unauthRole = new iam.Role(this, "UnauthRole", {
      assumedBy: new iam.FederatedPrincipal(
        "cognito-identity.amazonaws.com",
        {
          StringEquals: { "cognito-identity.amazonaws.com:aud": identityPool.ref },
          "ForAnyValue:StringLike": { "cognito-identity.amazonaws.com:amr": "unauthenticated" },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
      description: "Allows unauthenticated Cognito identities to invoke Nova 2.5 Sonic via bidirectional stream",
      maxSessionDuration: cdk.Duration.hours(1),
    });

    unauthRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "AllowNovaSonicBidirectionalStream",
        effect: iam.Effect.ALLOW,
        actions: ["bedrock:InvokeModelWithBidirectionalStream"],
        resources: [novaModelArn],
      }),
    );

    // Attach the role to the identity pool
    new cognito.CfnIdentityPoolRoleAttachment(this, "IdentityPoolRoles", {
      identityPoolId: identityPool.ref,
      roles: { unauthenticated: unauthRole.roleArn },
    });

    // -------------------------------------------------------------------------
    // S3 Deployment: sync web/ folder to the site bucket and invalidate CF
    // -------------------------------------------------------------------------
    new s3deploy.BucketDeployment(this, "SiteDeploy", {
      sources: [s3deploy.Source.asset(path.join(__dirname, "../../web"))],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
      prune: true,
    });

    // -------------------------------------------------------------------------
    // Outputs (used by the GitHub Actions workflow and the game's config.js)
    // -------------------------------------------------------------------------
    new cdk.CfnOutput(this, "SiteUrl", {
      value: `https://${distribution.distributionDomainName}`,
      description: "CloudFront URL for Pitch or Die",
      exportName: "PitchOrDieSiteUrl",
    });

    new cdk.CfnOutput(this, "IdentityPoolId", {
      value: identityPool.ref,
      description: "Cognito Identity Pool ID – used by the browser to get temporary Bedrock credentials",
      exportName: "PitchOrDieIdentityPoolId",
    });

    new cdk.CfnOutput(this, "CloudFrontDistributionId", {
      value: distribution.distributionId,
      description: "CloudFront distribution ID – used for cache invalidation in CI/CD",
      exportName: "PitchOrDieDistributionId",
    });

    new cdk.CfnOutput(this, "AwsRegion", {
      value: this.region,
      description: "AWS Region where the stack is deployed",
      exportName: "PitchOrDieRegion",
    });

    // Tags applied to every resource in the stack
    cdk.Tags.of(this).add("Project", "PitchOrDie");
    cdk.Tags.of(this).add("Environment", "prod");
    cdk.Tags.of(this).add("Event", "reInvent2026");
    cdk.Tags.of(this).add("ManagedBy", "cdk");
  }
}
