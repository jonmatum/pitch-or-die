#!/usr/bin/env node
/**
 * CDK app entry point.
 *
 * Environment is read from CDK_DEFAULT_ACCOUNT / CDK_DEFAULT_REGION, which are
 * set by the CDK CLI from the active AWS profile. Never hard-code account IDs.
 */
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { PitchOrDieStack } from "./stack";

const app = new cdk.App();

new PitchOrDieStack(app, "PitchOrDieStack", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
  description: "Pitch or Die – serverless voice game on Amazon Bedrock Nova 2.5 Sonic (re:Invent 2026 hackathon)",
});

app.synth();
