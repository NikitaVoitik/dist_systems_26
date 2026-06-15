// Environment configuration. Shard count is implied by the number of DB_SHARDS
// entries, so the cluster is resized purely by editing static config.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  shardUrls: required("DB_SHARDS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  remoteUrl: (process.env.REMOTE_URL ?? "http://35.238.81.141:9091").replace(
    /\/+$/,
    "",
  ),
  workerIntervalMs: Number(process.env.WORKER_INTERVAL_MS ?? 1000),
};
