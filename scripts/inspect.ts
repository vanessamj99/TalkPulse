/**
 * Inspect what TalkPulse actually stores in the single DynamoDB table for a
 * given talk — handy for the demo / for understanding the data model.
 *
 *   npm run inspect -- <talkId>
 *
 * Prints:
 *   • the TALK#<id> / META item (talk metadata + lifecycle)
 *   • the JOIN#<code> mapping item (join-code -> talkId, replaces a GSI)
 *   • the AGG#<bucket>#<type>#<shard> aggregate items (write-sharded counters),
 *     summarized by reaction type and showing a few raw shard rows.
 */

import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { doc } from "../lib/dynamo";

const TABLE = process.env.DYNAMODB_TABLE_NAME || process.env.DYNAMODB_TABLE || "TalkPulse";
const PK = process.env.DYNAMODB_TABLE_PARTITION_KEY || "PK";
const SK = process.env.DYNAMODB_TABLE_SORT_KEY || "SK";

async function main() {
  const talkId = process.argv[2];
  if (!talkId || talkId.startsWith("--")) {
    console.error("Usage: npm run inspect -- <talkId>");
    process.exit(1);
  }

  console.log(`Table : ${TABLE}  (region ${process.env.AWS_REGION || "us-east-1"})`);
  console.log(`Keys  : partition=${PK}  sort=${SK}`);
  console.log(`Talk  : ${talkId}\n`);

  // All items in this talk's partition: META + every AGG# shard item.
  const items: Record<string, unknown>[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const res = await doc().send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": PK },
        ExpressionAttributeValues: { ":pk": `TALK#${talkId}` },
        ExclusiveStartKey,
      })
    );
    for (const it of res.Items ?? []) items.push(it as Record<string, unknown>);
    ExclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (ExclusiveStartKey);

  const meta = items.find((i) => i[SK] === "META");
  const aggs = items.filter((i) => String(i[SK]).startsWith("AGG#"));

  console.log("── META item (talk metadata + lifecycle) ──────────────────────");
  if (!meta) {
    console.log("  (no META item — wrong talkId?)\n");
  } else {
    console.log(JSON.stringify(meta, null, 2), "\n");

    const joinCode = String(meta.joinCode || "");
    if (joinCode) {
      const j = await doc().send(
        new GetCommand({ TableName: TABLE, Key: { [PK]: `JOIN#${joinCode}`, [SK]: "JOIN" } })
      );
      console.log("── JOIN# mapping item (join-code -> talkId; no GSI) ───────────");
      console.log(JSON.stringify(j.Item ?? null, null, 2), "\n");
    }
  }

  console.log("── AGG# items (write-sharded atomic counters) ─────────────────");
  console.log(`  total shard items : ${aggs.length}`);

  const buckets = new Set<string>();
  const byType: Record<string, number> = {};
  let grand = 0;
  for (const a of aggs) {
    // AGG#<bucket>#<type>#<shard>
    const [, bucket, type] = String(a[SK]).split("#");
    buckets.add(bucket);
    const c = Number(a.count) || 0;
    byType[type] = (byType[type] || 0) + c;
    grand += c;
  }
  console.log(`  distinct buckets  : ${buckets.size}`);
  console.log(`  summed reactions  : ${grand}`);
  console.log(`  by type           :`, byType);

  console.log("\n  sample raw shard rows:");
  for (const a of aggs.slice(0, 6)) {
    console.log(`    ${PK}=${a[PK]}  ${SK}=${a[SK]}  count=${a.count}  ttl=${a.ttl}`);
  }
  if (aggs.length > 6) console.log(`    … and ${aggs.length - 6} more`);

  console.log(
    "\nNote: every reaction is a pure atomic ADD onto one of these shards; reads sum them back."
  );
}

main().catch((err) => {
  console.error("\n✗ inspect failed:", err);
  process.exit(1);
});
