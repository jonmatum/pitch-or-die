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
 *   - NOTE: the ALB is internet-facing on port 80 and is not yet restricted to
 *     CloudFront (no prefix-list or origin-secret check).
 *   - No SSH, no bastion, no console access.
 */

import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecsPatterns from "aws-cdk-lib/aws-ecs-patterns";
import * as ecr_assets from "aws-cdk-lib/aws-ecr-assets";
import * as path from "path";

const NOVA_SONIC_MODEL_ID = "amazon.nova-2-5-sonic";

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
      listenerPort: 80,
      healthCheckGracePeriod: cdk.Duration.seconds(30),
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
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      defaultRootObject: "index.html",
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
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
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
    // Cognito Identity Pool (retained for future use)
    // -------------------------------------------------------------------------
    const identityPool = new cognito.CfnIdentityPool(this, "IdentityPool", {
      identityPoolName: "PitchOrDieIdentityPool",
      allowUnauthenticatedIdentities: true,
    });
    const unauthRole = new iam.Role(this, "UnauthRole", {
      assumedBy: new iam.FederatedPrincipal(
        "cognito-identity.amazonaws.com",
        {
          StringEquals: { "cognito-identity.amazonaws.com:aud": identityPool.ref },
          "ForAnyValue:StringLike": { "cognito-identity.amazonaws.com:amr": "unauthenticated" },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
      maxSessionDuration: cdk.Duration.hours(1),
    });
    unauthRole.addToPolicy(new iam.PolicyStatement({
      sid: "AllowNovaSonicBidirectionalStream",
      effect: iam.Effect.ALLOW,
      actions: ["bedrock:InvokeModelWithBidirectionalStream"],
      resources: [novaModelArn],
    }));
    new cognito.CfnIdentityPoolRoleAttachment(this, "IdentityPoolRoles", {
      identityPoolId: identityPool.ref,
      roles: { unauthenticated: unauthRole.roleArn },
    });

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
    new cdk.CfnOutput(this, "IdentityPoolId", {
      value: identityPool.ref,
      exportName: "PitchOrDieIdentityPoolId",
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
