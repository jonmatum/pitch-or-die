/**
 * PitchOrDieStack
 *
 * Architecture (AWS Well-Architected):
 *
 *   Browser  -->  CloudFront (HTTPS, OAC, security headers)
 *       |                |
 *       |          S3 (static frontend, private)
 *       |
 *       v  /socket.io/* and /health
 *   CloudFront  -->  ALB  -->  ECS Fargate (Node.js server)
 *                                   |
 *                                   v  SigV4 HTTP/2 bidirectional stream
 *                             Amazon Bedrock – Nova 2.5 Sonic
 *
 * Security:
 *   - S3 private, OAC, SSL-only, versioned, access logging.
 *   - CloudFront TLS 1.2+, HSTS, CSP, X-Frame DENY.
 *   - Fargate task role: bedrock:InvokeModel and
 *     bedrock:InvokeModelWithBidirectionalStream on the exact model ARN only.
 *   - ALB accepts port 80 only from the CloudFront origin-facing prefix list,
 *     and only requests carrying a secret X-Origin-Verify header (the listener
 *     default action is a 403).
 *   - AWS WAF on CloudFront: per-IP rate limits (tighter on /socket.io/*) and
 *     the AWS IP reputation list.
 *   - No Cognito identity pool: browsers never hold AWS credentials.
 *   - Optional monthly budget alert (ALERT_EMAIL env or context alertEmail, budgetUsd).
 *   - No SSH, no bastion, no console access.
 */

import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecsPatterns from "aws-cdk-lib/aws-ecs-patterns";
import * as ecr_assets from "aws-cdk-lib/aws-ecr-assets";
import * as path from "path";

const NOVA_SONIC_MODEL_ID = "amazon.nova-2-5-sonic";

// AWS-managed prefix list com.amazonaws.global.cloudfront.origin-facing (us-east-1).
// Prefix list IDs differ per region; look the ID up before deploying elsewhere.
const CLOUDFRONT_ORIGIN_PREFIX_LIST_US_EAST_1 = "pl-3b927c52";

export class PitchOrDieStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    // -------------------------------------------------------------------------
    // S3: log bucket
    // -------------------------------------------------------------------------
    const logBucket = new s3.Bucket(this, "LogBucket", {
      bucketName: `pitch-or-die-logs-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
    });

    // -------------------------------------------------------------------------
    // S3: frontend bucket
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
    // VPC: minimal — 2 AZs, public subnets only (no NAT gateway cost)
    // -------------------------------------------------------------------------
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      ],
    });

    // -------------------------------------------------------------------------
    // ECS Fargate: Node.js server (Socket.IO + Bedrock bidirectional stream)
    // -------------------------------------------------------------------------
    const novaModelArn = this.formatArn({
      service: "bedrock",
      resource: "foundation-model",
      resourceName: NOVA_SONIC_MODEL_ID,
      arnFormat: cdk.ArnFormat.SLASH_RESOURCE_NAME,
      account: "",   // foundation-model ARNs have no account id; the default would never match
    });

    const taskRole = new iam.Role(this, "TaskRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: "Fargate task role - Nova 2.5 Sonic bidirectional stream only",
    });
    taskRole.addToPolicy(new iam.PolicyStatement({
      sid: "AllowNovaSonicStream",
      effect: iam.Effect.ALLOW,
      // Bedrock authorizes the bidirectional stream call as both actions.
      actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithBidirectionalStream"],
      resources: [novaModelArn],
    }));

    const serverImage = new ecr_assets.DockerImageAsset(this, "ServerImage", {
      directory: path.join(__dirname, "../../"),  // repo root so Dockerfile can copy web/
      file: "server/Dockerfile",
      platform: ecr_assets.Platform.LINUX_AMD64,
      exclude: ["**/node_modules", "infra/dist", "infra/cdk.out", ".git", "docs/screenshots", ".github"],
    });

    // Shared secret CloudFront adds to origin requests; the ALB rejects anything without it.
    const originSecret = new secretsmanager.Secret(this, "OriginVerifySecret", {
      description: "Value of the X-Origin-Verify header CloudFront sends to the ALB",
      generateSecretString: { excludePunctuation: true, passwordLength: 40 },
    });

    const cluster = new ecs.Cluster(this, "Cluster", { vpc, containerInsights: false });

    const fargateService = new ecsPatterns.ApplicationLoadBalancedFargateService(this, "FargateService", {
      cluster,
      cpu: 256,
      memoryLimitMiB: 512,
      desiredCount: 1,
      assignPublicIp: true,   // needed in public subnet without NAT
      taskImageOptions: {
        image: ecs.ContainerImage.fromDockerImageAsset(serverImage),
        taskRole,
        containerPort: 3000,
        environment: {
          AWS_REGION:          this.region,
          NOVA_SONIC_MODEL_ID: NOVA_SONIC_MODEL_ID,
          PORT:                "3000",
        },
      },
      publicLoadBalancer: true,
      openListener: false,   // ingress is added below, from CloudFront only
      listenerPort: 80,
      healthCheckGracePeriod: cdk.Duration.seconds(30),
    });

    // ALB ingress: CloudFront origin-facing addresses only.
    if (this.region !== "us-east-1" && !cdk.Token.isUnresolved(this.region)) {
      throw new Error("Set the CloudFront origin-facing prefix list ID for this region in stack.ts");
    }
    fargateService.loadBalancer.connections.allowFrom(
      ec2.Peer.prefixList(CLOUDFRONT_ORIGIN_PREFIX_LIST_US_EAST_1),
      ec2.Port.tcp(80),
      "CloudFront origin-facing",
    );

    // Default action rejects; only requests with the secret header reach the service.
    (fargateService.listener.node.defaultChild as elbv2.CfnListener).defaultActions = [{
      type: "fixed-response",
      fixedResponseConfig: { statusCode: "403", contentType: "text/plain", messageBody: "forbidden" },
    }];
    fargateService.listener.addAction("VerifiedOrigin", {
      priority: 1,
      conditions: [elbv2.ListenerCondition.httpHeader("X-Origin-Verify", [originSecret.secretValue.unsafeUnwrap()])],
      action: elbv2.ListenerAction.forward([fargateService.targetGroup]),
    });

    // Health check on /health
    fargateService.targetGroup.configureHealthCheck({
      path: "/health",
      interval: cdk.Duration.seconds(15),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    });

    const albDnsName = fargateService.loadBalancer.loadBalancerDnsName;

    // -------------------------------------------------------------------------
    // CloudFront OAC + security headers
    // -------------------------------------------------------------------------
    const oac = new cloudfront.S3OriginAccessControl(this, "OAC", {
      description: "OAC for Pitch or Die site bucket",
    });

    const headersPolicy = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      responseHeadersPolicyName: "PitchOrDieSecurityHeaders",
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.days(365),
          includeSubdomains: true, preload: true, override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        xssProtection: { protection: true, modeBlock: true, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        contentSecurityPolicy: {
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

    const albOrigin = new origins.HttpOrigin(albDnsName, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
      customHeaders: { "X-Origin-Verify": originSecret.secretValue.unsafeUnwrap() },
    });

    // -------------------------------------------------------------------------
    // WAF: rate limits and IP reputation in front of CloudFront
    // -------------------------------------------------------------------------
    const visibility = (name: string): wafv2.CfnWebACL.VisibilityConfigProperty => ({
      cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: name,
    });
    const webAcl = new wafv2.CfnWebACL(this, "WebAcl", {
      scope: "CLOUDFRONT",
      defaultAction: { allow: {} },
      visibilityConfig: visibility("PitchOrDieWebAcl"),
      rules: [
        {
          name: "IpReputation",
          priority: 0,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesAmazonIpReputationList" } },
          visibilityConfig: visibility("IpReputation"),
        },
        {
          // Each game round is one socket connection; this allows about 20 rounds per 5 minutes per IP.
          name: "RateLimitSocket",
          priority: 1,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 100,
              evaluationWindowSec: 300,
              aggregateKeyType: "IP",
              scopeDownStatement: {
                byteMatchStatement: {
                  searchString: "/socket.io/",
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: "STARTS_WITH",
                  textTransformations: [{ priority: 0, type: "NONE" }],
                },
              },
            },
          },
          visibilityConfig: visibility("RateLimitSocket"),
        },
        {
          name: "RateLimitAll",
          priority: 2,
          action: { block: {} },
          statement: { rateBasedStatement: { limit: 2000, evaluationWindowSec: 300, aggregateKeyType: "IP" } },
          visibilityConfig: visibility("RateLimitAll"),
        },
      ],
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      defaultRootObject: "index.html",
      webAclId: webAcl.attrArn,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket, { originAccessControl: oac }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headersPolicy,
      },
      additionalBehaviors: {
        "/socket.io/*": {
          origin: albOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,   // forwards Host so the server can check Origin
        },
        "/health": {
          origin: albOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        },
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" },
      ],
      enableLogging: true,
      logBucket,
      logFilePrefix: "cloudfront/",
      comment: "Pitch or Die – re:Invent 2026 hackathon",
    });

    // -------------------------------------------------------------------------
    // Budget alert (optional): set ALERT_EMAIL or pass -c alertEmail=you@example.com [-c budgetUsd=25]
    // -------------------------------------------------------------------------
    const alertEmail = (this.node.tryGetContext("alertEmail") ?? process.env.ALERT_EMAIL) as string | undefined;
    if (alertEmail) {
      const subscribers = [{ subscriptionType: "EMAIL", address: alertEmail }];
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetName: "PitchOrDieMonthly",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: Number(this.node.tryGetContext("budgetUsd") ?? 25), unit: "USD" },
        },
        notificationsWithSubscribers: [
          { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 80, thresholdType: "PERCENTAGE" }, subscribers },
          { notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" }, subscribers },
        ],
      });
    }

    // -------------------------------------------------------------------------
    // S3 deployment
    // -------------------------------------------------------------------------
    new s3deploy.BucketDeployment(this, "SiteDeploy", {
      sources: [s3deploy.Source.asset(path.join(__dirname, "../../web"))],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
      prune: true,
    });

    // -------------------------------------------------------------------------
    // Outputs
    // -------------------------------------------------------------------------
    new cdk.CfnOutput(this, "SiteUrl", {
      value: `https://${distribution.distributionDomainName}`,
      description: "Live game URL",
      exportName: "PitchOrDieSiteUrl",
    });
    new cdk.CfnOutput(this, "AlbUrl", {
      value: `http://${albDnsName}`,
      description: "ALB direct URL (for debugging only)",
      exportName: "PitchOrDieAlbUrl",
    });
    new cdk.CfnOutput(this, "CloudFrontDistributionId", {
      value: distribution.distributionId,
      exportName: "PitchOrDieDistributionId",
    });
    new cdk.CfnOutput(this, "AwsRegion", {
      value: this.region,
      exportName: "PitchOrDieRegion",
    });

    cdk.Tags.of(this).add("Project",     "PitchOrDie");
    cdk.Tags.of(this).add("Environment", "prod");
    cdk.Tags.of(this).add("Event",       "reInvent2026");
    cdk.Tags.of(this).add("ManagedBy",   "cdk");
  }
}
