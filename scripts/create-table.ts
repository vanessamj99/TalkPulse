/**
 * Provision the TalkPulse single table. Idempotent: safe to run repeatedly.
 *
 *   npm run create-table
 *
 * Creates:
 *   - PK (S) HASH / SK (S) RANGE
 *   - GSI1: GSI1PK (S) HASH / GSI1SK (S) RANGE  (join-code lookups), ALL projection
 *   - PAY_PER_REQUEST (on-demand) billing
 *   - TTL on attribute `ttl`
 *
 * Credentials/region are read from env (AWS_REGION + standard AWS creds).
 */

import "dotenv/config";
import {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  UpdateTimeToLiveCommand,
  DescribeTimeToLiveCommand,
  waitUntilTableExists,
  ResourceInUseException,
} from "@aws-sdk/client-dynamodb";

const TABLE = process.env.DYNAMODB_TABLE || "TalkPulse";
const REGION = process.env.AWS_REGION || "us-east-1";

async function main() {
  if (!process.env.AWS_ACCESS_KEY_ID && !process.env.AWS_PROFILE) {
    console.warn(
      "⚠️  No AWS_ACCESS_KEY_ID / AWS_PROFILE in env — relying on the default " +
        "credential provider chain. Run `vercel env pull .env.local` or set creds in .env.local."
    );
  }

  const client = new DynamoDBClient({ region: REGION });
  console.log(`→ Region: ${REGION}, Table: ${TABLE}`);

  let created = false;
  try {
    await client.send(
      new CreateTableCommand({
        TableName: TABLE,
        BillingMode: "PAY_PER_REQUEST",
        AttributeDefinitions: [
          { AttributeName: "PK", AttributeType: "S" },
          { AttributeName: "SK", AttributeType: "S" },
          { AttributeName: "GSI1PK", AttributeType: "S" },
          { AttributeName: "GSI1SK", AttributeType: "S" },
        ],
        KeySchema: [
          { AttributeName: "PK", KeyType: "HASH" },
          { AttributeName: "SK", KeyType: "RANGE" },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: "GSI1",
            KeySchema: [
              { AttributeName: "GSI1PK", KeyType: "HASH" },
              { AttributeName: "GSI1SK", KeyType: "RANGE" },
            ],
            Projection: { ProjectionType: "ALL" },
          },
        ],
      })
    );
    created = true;
    console.log("✓ CreateTable issued, waiting for ACTIVE…");
  } catch (err) {
    if (err instanceof ResourceInUseException) {
      console.log("• Table already exists — skipping create.");
    } else {
      throw err;
    }
  }

  await waitUntilTableExists(
    { client, maxWaitTime: 120 },
    { TableName: TABLE }
  );
  const desc = await client.send(new DescribeTableCommand({ TableName: TABLE }));
  console.log(`✓ Table status: ${desc.Table?.TableStatus}`);

  // Enable TTL on `ttl` (idempotent — skip if already enabled).
  const ttl = await client.send(
    new DescribeTimeToLiveCommand({ TableName: TABLE })
  );
  const ttlStatus = ttl.TimeToLiveDescription?.TimeToLiveStatus;
  if (ttlStatus === "ENABLED" || ttlStatus === "ENABLING") {
    console.log(`• TTL already ${ttlStatus} on '${ttl.TimeToLiveDescription?.AttributeName}'.`);
  } else {
    await client.send(
      new UpdateTimeToLiveCommand({
        TableName: TABLE,
        TimeToLiveSpecification: { Enabled: true, AttributeName: "ttl" },
      })
    );
    console.log("✓ TTL enabled on attribute 'ttl'.");
  }

  console.log(
    `\n✅ Done. ${created ? "Created" : "Verified"} '${TABLE}' (PAY_PER_REQUEST, GSI1, TTL).`
  );
}

main().catch((err) => {
  console.error("✗ create-table failed:", err);
  process.exit(1);
});
