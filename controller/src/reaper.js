/**
 * Real PaaS platforms (Heroku's free tier being the most famous example)
 * automatically put idle apps to sleep to avoid wasting resources on
 * deployments nobody is actively using. This module reimplements that
 * idea: every CHECK_INTERVAL_MS, it looks at every "running" deployment,
 * checks how much CPU it has actually used since the last check, and
 * stops it once it's looked essentially idle for several checks in a row.
 *
 * This is a genuine (if simplified) signal of activity rather than a
 * blunt timer — a container doing real work will show CPU usage growing
 * between samples; a container just sitting there waiting for requests
 * will not.
 */

const pool = require("./db");
const { getContainerCpuUsageDelta, stopContainer } = require("./docker");
const { removeRouteConfig } = require("./traefikConfig");

const IDLE_CHECKS_THRESHOLD = parseInt(process.env.IDLE_CHECKS_THRESHOLD || "5", 10);
const CHECK_INTERVAL_MS = parseInt(process.env.REAPER_INTERVAL_MS || "60000", 10);
const CPU_IDLE_THRESHOLD_NANOS = 1_000_000; // ~1ms of CPU time between samples counts as "idle"

// In-memory counter of consecutive idle checks per container. Simple and
// sufficient for a single-controller-instance demo; a multi-instance
// production version would move this into Redis or the database instead.
const idleCounts = new Map();

async function checkAndReapOnce() {
  const { rows } = await pool.query(
    "SELECT id, container_id, subdomain FROM deployments WHERE status = 'running'"
  );

  for (const deployment of rows) {
    try {
      const cpuDelta = await getContainerCpuUsageDelta(deployment.container_id);
      const isIdle = cpuDelta < CPU_IDLE_THRESHOLD_NANOS;
      const previousCount = idleCounts.get(deployment.container_id) || 0;

      if (isIdle) {
        const newCount = previousCount + 1;
        idleCounts.set(deployment.container_id, newCount);

        if (newCount >= IDLE_CHECKS_THRESHOLD) {
          await stopContainer(deployment.container_id);
          removeRouteConfig(deployment.subdomain);
          await pool.query(
            "UPDATE deployments SET status = 'stopped', updated_at = now() WHERE id = $1",
            [deployment.id]
          );
          idleCounts.delete(deployment.container_id);
          console.log(`[reaper] stopped idle deployment "${deployment.subdomain}"`);
        }
      } else {
        idleCounts.set(deployment.container_id, 0);
      }
    } catch (err) {
      // A container that's already gone, or a transient stats error,
      // shouldn't crash the whole reaper loop for every other deployment.
      console.error(`[reaper] check failed for "${deployment.subdomain}":`, err.message);
    }
  }
}

function startReaper() {
  console.log(
    `[reaper] started — checking every ${CHECK_INTERVAL_MS}ms, ` +
      `stopping after ${IDLE_CHECKS_THRESHOLD} consecutive idle checks`
  );
  setInterval(() => {
    checkAndReapOnce().catch((err) => console.error("[reaper] loop error:", err.message));
  }, CHECK_INTERVAL_MS);
}

module.exports = { startReaper };
