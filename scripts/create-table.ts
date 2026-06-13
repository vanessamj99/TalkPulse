/**
 * Verify the pre-provisioned TalkPulse table (the Vercel AWS Databases
 * integration creates it for us). This is a NO-OP for creation — the OIDC role
 * typically lacks CreateTable — it only describes the table and reports its
 * key schema, billing mode, and TTL so you can confirm the data layer's
 * assumptions line up with what was provisioned.
 *
 *   npm run create-table
 */

import { config } from "dotenv";
config({ path: ".env.local" }); // vercel env pull writes here (incl. VERCEL_OIDC_TOKEN)
config({ path: ".env" }); // fallback; does not override already-set vars
import {
  DynamoDBClient,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
} from "@aws-sdk/client-dynamodb";
import { awsCredentialsProvider } from "@vercel/functions/oidc";

const TABLE =
  process.env.DYNAMODB_TABLE_NAME || process.env.DYNAMODB_TABLE || "TalkPulse";
const REGION = process.env.AWS_REGION || "us-east-1";
const ROLE_ARN = process.env.AWS_ROLE_ARN;

function client() {
  return new DynamoDBClient({
    region: REGION,
    ...(ROLE_ARN ? { credentials: awsCredentialsProvider({ roleArn: ROLE_ARN }) } : {}),
  });
}

async function main() {
  if (!ROLE_ARN) {
    console.warn(
      "⚠️  No AWS_ROLE_ARN in env — falling back to the default credential chain.\n" +
        "    Run `vercel env pull .env.local` to pull the OIDC role config."
    );
  }
  console.log(`→ Region: ${REGION}, Table: ${TABLE}`);

  const c = client();
  const desc = await c.send(new DescribeTableCommand({ TableName: TABLE }));
  const t = desc.Table;
  console.log(`✓ Table exists — status: ${t?.TableStatus}`);
  console.log(
    `  billing: ${t?.BillingModeSummary?.BillingMode ?? "(provisioned)"}`
  );
  console.log("  key schema:");
  for (const k of t?.KeySchema ?? []) {
    console.log(`    - ${(k.KeyType ?? "?").padEnd(5)} ${k.AttributeName}`);
  }
  if (t?.GlobalSecondaryIndexes?.length) {
    console.log(
      `  GSIs: ${t.GlobalSecondaryIndexes.map((g) => g.IndexName).join(", ")}`
    );
  } else {
    console.log("  GSIs: none (join lookups use a single-table mapping item)");
  }

  try {
    const ttl = await c.send(new DescribeTimeToLiveCommand({ TableName: TABLE }));
    const d = ttl.TimeToLiveDescription;
    console.log(
      `  TTL: ${d?.TimeToLiveStatus}${d?.AttributeName ? ` on '${d.AttributeName}'` : ""}`
    );
    if (d?.TimeToLiveStatus !== "ENABLED" || d?.AttributeName !== "ttl") {
      console.log(
        "  ⓘ For auto-expiry, enable TTL on attribute 'ttl' in the AWS console" +
          " (the OIDC role may not have permission to set it programmatically)."
      );
    }
  } catch {
    console.log("  TTL: (could not read — role may lack DescribeTimeToLive)");
  }

  // Sanity-check the env key-name config against the real schema.
  const pkName = process.env.DYNAMODB_TABLE_PARTITION_KEY;
  const skName = process.env.DYNAMODB_TABLE_SORT_KEY;
  const realPk = t?.KeySchema?.find((k) => k.KeyType === "HASH")?.AttributeName;
  const realSk = t?.KeySchema?.find((k) => k.KeyType === "RANGE")?.AttributeName;
  if (pkName && realPk && pkName !== realPk) {
    console.warn(`  ⚠️ DYNAMODB_TABLE_PARTITION_KEY=${pkName} but table HASH key is ${realPk}`);
  }
  if (skName && realSk && skName !== realSk) {
    console.warn(`  ⚠️ DYNAMODB_TABLE_SORT_KEY=${skName} but table RANGE key is ${realSk}`);
  }

  console.log(`\n✅ '${TABLE}' is ready to use.`);
}

main().catch((err) => {
  console.error("✗ describe-table failed:", err);
  process.exit(1);
});
