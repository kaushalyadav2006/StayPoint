/**
 * One-time cleanup script for accounts already marked `isDeleted: true`.
 *
 * Defaults to DRY-RUN mode (no database writes or asset deletions).
 * Pass `--apply` only when you are ready to apply changes to the target DB.
 *
 * Usage:
 *   node scripts/cleanupDeletedAccounts.js                  # dry run
 *   node scripts/cleanupDeletedAccounts.js --apply          # execute cleanup
 */

require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const { cleanupLegacyDeletedAccounts } = require("../utils/accountDeletion.js");

function parseArgs(argv) {
  const args = argv.slice(2);
  const apply = args.includes("--apply");
  const dryRun = !apply || args.includes("--dry-run");
  const mongoFlag = args.find((arg) => arg.startsWith("--mongo-url="));
  const mongoUrl = mongoFlag
    ? mongoFlag.slice("--mongo-url=".length).trim()
    : String(process.env.ATLASDB_URL || process.env.MONGO_URI || "").trim();
  return { dryRun, apply, mongoUrl };
}

async function runCli() {
  const { dryRun, mongoUrl } = parseArgs(process.argv);
  if (!mongoUrl) {
    throw new Error("Missing database URL. Set ATLASDB_URL / MONGO_URI or pass --mongo-url=...");
  }

  await mongoose.connect(mongoUrl);
  try {
    const report = await cleanupLegacyDeletedAccounts({ dryRun });
    console.log(JSON.stringify(report, null, 2));
    if (dryRun) {
      console.log("\nDRY-RUN COMPLETE: No documents or assets were modified. Re-run with --apply to commit changes.");
    } else {
      console.log("\nCLEANUP APPLIED.");
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { parseArgs, runCli };
