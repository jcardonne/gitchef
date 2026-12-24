// Deletes old versioned bundles (vX.Y.Z/...) from the updater R2 bucket, keeping
// the newest KEEP versions (default 2: the current release + one to roll back
// to). latest.json and any non-versioned key are never touched. Run in the
// publish job AFTER latest.json points at the new release.
//
// Env:
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, BUCKET   as for the upload step
//   VERSION   version just published; always kept, even if not the highest
//   KEEP      how many newest versions to keep (default 2)
//   DRY_RUN   "1" lists what would be deleted without deleting

const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, BUCKET: bucket } = process.env;
if (!token || !account || !bucket) {
  throw new Error("CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and BUCKET are required");
}
const keepCount = Number(process.env.KEEP ?? 2);
const current = (process.env.VERSION ?? "").replace(/^v/, "");
const dryRun = process.env.DRY_RUN === "1";
if (!Number.isInteger(keepCount) || keepCount < 1) throw new Error("KEEP must be an integer >= 1");

const api = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects`;
const headers = { Authorization: `Bearer ${token}` };

async function call(url, init) {
  const res = await fetch(url, { ...init, headers });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(`${init?.method ?? "GET"} ${url}: ${JSON.stringify(body.errors)}`);
  return body;
}

const objects = [];
for (let cursor = ""; ; ) {
  const body = await call(`${api}?per_page=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
  objects.push(...body.result);
  cursor = body.result_info?.cursor ?? "";
  if (!cursor || !body.result_info?.is_truncated) break;
}

const versionOf = (key) => /^v(\d+\.\d+\.\d+)\//.exec(key)?.[1];
const semver = (v) => v.split(".").map(Number);
const versions = [...new Set(objects.map((o) => versionOf(o.key)).filter(Boolean))].sort((a, b) => {
  const [x, y] = [semver(a), semver(b)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
});
const keep = new Set(versions.slice(0, keepCount));
if (current) keep.add(current);

const doomed = objects.filter((o) => {
  const v = versionOf(o.key);
  return v && !keep.has(v);
});
const bytes = doomed.reduce((n, o) => n + o.size, 0);
console.log(`keeping ${[...keep].join(", ")}; deleting ${doomed.length} objects (${(bytes / 1e6).toFixed(1)} MB)`);

for (const o of doomed) {
  console.log(`${dryRun ? "would delete" : "delete"} ${o.key} (${o.size})`);
  if (!dryRun) await call(`${api}/${encodeURIComponent(o.key)}`, { method: "DELETE" });
}
