const express = require("express");
const path = require("path");
const { v4: uuidv4 } = require("uuid");

const pool = require("../db");
const { cloneRepo } = require("../git");
const { detectAndPrepare } = require("../buildpacks");
const {
  buildImage,
  createAndStartContainer,
  stopContainer,
  startContainer,
  removeContainer,
  removeImage,
  getContainerLogs,
} = require("../docker");
const logBus = require("../logBus");
const { writeRouteConfig, removeRouteConfig } = require("../traefikConfig");

const router = express.Router();
const WORKSPACE_DIR = process.env.WORKSPACE_DIR || "/app/workspace";

// Generates a short, URL-safe subdomain like "swift-otter-4f2a"
function generateSubdomain() {
  const adjectives = ["swift", "calm", "bold", "quiet", "bright", "brave", "eager", "kind"];
  const animals = ["otter", "falcon", "panda", "lynx", "heron", "wolf", "ibis", "orca"];
  const adjective = adjectives[Math.floor(Math.random() * adjectives.length)];
  const animal = animals[Math.floor(Math.random() * animals.length)];
  const suffix = Math.random().toString(16).slice(2, 6);
  return `${adjective}-${animal}-${suffix}`;
}

/**
 * POST /api/deployments
 * Kicks off the full pipeline: clone -> detect buildpack -> build image ->
 * create + start container -> wire up Traefik labels. Responds immediately
 * with the new deployment's id/subdomain so the dashboard can open a
 * websocket and watch the build happen live, rather than blocking the
 * HTTP request for however long the build takes.
 */
router.post("/deployments", async (req, res) => {
  const { repoUrl, name } = req.body;
  if (!repoUrl) {
    return res.status(400).json({ error: "repoUrl is required" });
  }

  const id = uuidv4();
  const subdomain = generateSubdomain();
  const displayName = name || repoUrl.split("/").pop().replace(/\.git$/, "");

  await pool.query(
    `INSERT INTO deployments (id, name, repo_url, subdomain, status)
     VALUES ($1, $2, $3, $4, 'pending')`,
    [id, displayName, repoUrl, subdomain]
  );

  res.status(202).json({ id, subdomain, status: "pending" });

  // Run the actual pipeline in the background — the person is now
  // watching it happen live via the websocket log stream.
  runDeploymentPipeline(id, repoUrl, subdomain).catch((err) => {
    console.error(`[deploy ${id}] fatal pipeline error:`, err.message);
  });
});

async function runDeploymentPipeline(id, repoUrl, subdomain) {
  const repoDir = path.join(WORKSPACE_DIR, id);
  const imageTag = `deployhub-app-${subdomain}:latest`;

  try {
    await setStatus(id, "building");
    logBus.publish(id, `Cloning ${repoUrl} ...`);
    await cloneRepo(repoUrl, repoDir);

    logBus.publish(id, "Detecting build strategy...");
    const { strategy, internalPort } = detectAndPrepare(repoDir);
    logBus.publish(id, `Detected strategy: ${strategy} (internal port ${internalPort})`);

    await pool.query(
      "UPDATE deployments SET build_strategy = $1, internal_port = $2 WHERE id = $3",
      [strategy, internalPort, id]
    );

    logBus.publish(id, `Building image ${imageTag} ...`);
    await buildImage(repoDir, imageTag, (line) => logBus.publish(id, line));
    logBus.publish(id, "Image build complete.");

    logBus.publish(id, "Starting container...");
    const { containerId, containerName } = await createAndStartContainer({
      imageTag,
      subdomain,
      envVars: { PORT: String(internalPort) },
    });

    writeRouteConfig({ subdomain, containerName, internalPort });

    await pool.query(
      `UPDATE deployments
       SET image_tag = $1, container_id = $2, status = 'running', updated_at = now()
       WHERE id = $3`,
      [imageTag, containerId, id]
    );

    logBus.publish(id, `Deployed! Available at /apps/${subdomain}/`);
    logBus.publish(id, "__DONE__");
  } catch (err) {
    logBus.publish(id, `ERROR: ${err.message}`);
    logBus.publish(id, "__DONE__");
    await pool.query(
      "UPDATE deployments SET status = 'failed', error_message = $1, updated_at = now() WHERE id = $2",
      [err.message, id]
    );
  }
}

async function setStatus(id, status) {
  await pool.query("UPDATE deployments SET status = $1, updated_at = now() WHERE id = $2", [status, id]);
}

// GET /api/deployments — list everything, newest first
router.get("/deployments", async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM deployments ORDER BY created_at DESC");
  res.json(rows);
});

// GET /api/deployments/:id — single deployment detail
router.get("/deployments/:id", async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM deployments WHERE id = $1", [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "not found" });
  res.json(rows[0]);
});

// GET /api/deployments/:id/logs — recent container logs (polled, not live)
router.get("/deployments/:id/logs", async (req, res) => {
  const { rows } = await pool.query("SELECT container_id FROM deployments WHERE id = $1", [req.params.id]);
  if (rows.length === 0 || !rows[0].container_id) {
    return res.status(404).json({ error: "no container for this deployment" });
  }
  try {
    const logs = await getContainerLogs(rows[0].container_id);
    res.json({ logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/deployments/:id/stop
router.post("/deployments/:id/stop", async (req, res) => {
  const { rows } = await pool.query("SELECT container_id, subdomain FROM deployments WHERE id = $1", [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "not found" });

  await stopContainer(rows[0].container_id);
  removeRouteConfig(rows[0].subdomain);
  await pool.query("UPDATE deployments SET status = 'stopped', updated_at = now() WHERE id = $1", [req.params.id]);
  res.json({ status: "stopped" });
});

// POST /api/deployments/:id/start — wake a stopped (or idle-reaped) deployment back up
router.post("/deployments/:id/start", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT container_id, subdomain, internal_port FROM deployments WHERE id = $1",
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "not found" });

  const { container_id, subdomain, internal_port } = rows[0];
  await startContainer(container_id);
  writeRouteConfig({ subdomain, containerName: `deployhub-${subdomain}`, internalPort: internal_port });
  await pool.query("UPDATE deployments SET status = 'running', updated_at = now() WHERE id = $1", [req.params.id]);
  res.json({ status: "running" });
});

// POST /api/deployments/:id/redeploy — pull latest code and rebuild from scratch
router.post("/deployments/:id/redeploy", async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM deployments WHERE id = $1", [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "not found" });
  const deployment = rows[0];

  if (deployment.container_id) {
    await removeContainer(deployment.container_id);
  }

  res.status(202).json({ status: "redeploying" });
  runDeploymentPipeline(deployment.id, deployment.repo_url, deployment.subdomain).catch((err) => {
    console.error(`[redeploy ${deployment.id}] fatal error:`, err.message);
  });
});

// DELETE /api/deployments/:id — full teardown: container, image, DB record
router.delete("/deployments/:id", async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM deployments WHERE id = $1", [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "not found" });
  const deployment = rows[0];

  if (deployment.container_id) await removeContainer(deployment.container_id);
  if (deployment.image_tag) await removeImage(deployment.image_tag);
  removeRouteConfig(deployment.subdomain);
  await pool.query("DELETE FROM deployments WHERE id = $1", [req.params.id]);

  res.json({ status: "removed" });
});

module.exports = router;
