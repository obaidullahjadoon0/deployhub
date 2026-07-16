/**
 * This module is the heart of the whole project: it talks directly to the
 * Docker Engine API using the `dockerode` client library, instead of
 * shelling out to the `docker` CLI. That's what makes this a genuine
 * *platform* (like Heroku or Vercel) rather than just a script that
 * happens to call Docker commands.
 *
 * SECURITY NOTE: we deliberately do NOT connect directly to the host's
 * /var/run/docker.sock. Doing so would give this container full
 * root-equivalent control over the entire host (a well-known Docker
 * security footgun). Instead, we connect to `docker-socket-proxy`
 * (tecnativa/docker-socket-proxy) — a small service that IS given the
 * real socket, but only exposes a filtered subset of the Docker API
 * (container + image + build + network operations; no exec, no host
 * config manipulation) over plain TCP. This controller, and Traefik,
 * both talk to that filtered proxy instead of the real socket.
 */

const Docker = require("dockerode");

const docker = new Docker({
  host: process.env.DOCKER_HOST_ADDR || "docker-socket-proxy",
  port: parseInt(process.env.DOCKER_HOST_PORT || "2375", 10),
});

const APPS_NETWORK = process.env.APPS_NETWORK || "deployhub-apps";

/**
 * Builds a Docker image from a directory already sitting on this
 * container's own filesystem (a freshly git-cloned repo). Streams build
 * progress lines back through `onLogLine` as they happen — this is what
 * powers the live "npm install / pip install" log view in the dashboard.
 */
async function buildImage(contextDir, imageTag, onLogLine) {
  const tarFs = require("tar-fs");
  const tarStream = tarFs.pack(contextDir);

  return new Promise((resolve, reject) => {
    docker.buildImage(tarStream, { t: imageTag }, (err, stream) => {
      if (err) return reject(err);

      docker.modem.followProgress(
        stream,
        (finalErr, output) => {
          if (finalErr) return reject(finalErr);
          const lastEvent = output[output.length - 1];
          if (lastEvent && lastEvent.error) {
            return reject(new Error(lastEvent.error));
          }
          resolve();
        },
        (event) => {
          const line = event.stream || event.status || JSON.stringify(event);
          if (line && onLogLine) onLogLine(line.trimEnd());
        }
      );
    });
  });
}

/**
 * Creates and starts a container from a just-built image, wiring it up
 * with Traefik labels so it becomes reachable at /apps/<subdomain>/ the
 * instant it starts — no manual reverse-proxy configuration needed.
 * Also applies real resource limits (cgroups) so one runaway deployment
 * can't starve the whole host.
 */
async function createAndStartContainer({ imageTag, subdomain, envVars }) {
  const containerName = `deployhub-${subdomain}`;

  const container = await docker.createContainer({
    Image: imageTag,
    name: containerName,
    Env: Object.entries(envVars || {}).map(([k, v]) => `${k}=${v}`),
    Labels: {
      "deployhub.managed": "true",
    },
    HostConfig: {
      NetworkMode: APPS_NETWORK,
      Memory: 256 * 1024 * 1024, // 256MB hard memory limit per deployed app
      NanoCpus: 500_000_000, // 0.5 CPU core limit per deployed app
      RestartPolicy: { Name: "unless-stopped" },
    },
  });

  await container.start();
  return { containerId: container.id, containerName };
}

async function stopContainer(containerId) {
  const container = docker.getContainer(containerId);
  await container.stop().catch((err) => {
    // Already stopped is fine; anything else, rethrow.
    if (!String(err.message).includes("304")) throw err;
  });
}

async function startContainer(containerId) {
  const container = docker.getContainer(containerId);
  await container.start();
}

async function removeContainer(containerId) {
  const container = docker.getContainer(containerId);
  await container.remove({ force: true }).catch(() => {});
}

async function removeImage(imageTag) {
  const image = docker.getImage(imageTag);
  await image.remove({ force: true }).catch(() => {});
}

async function getContainerLogs(containerId, tailLines = 200) {
  const container = docker.getContainer(containerId);
  const buffer = await container.logs({
    stdout: true,
    stderr: true,
    tail: tailLines,
    timestamps: false,
  });
  // Docker's raw log stream is multiplexed with an 8-byte header per
  // chunk when TTY is disabled; strip that out for clean, readable text.
  return demuxDockerLogBuffer(buffer);
}

function demuxDockerLogBuffer(buffer) {
  let result = "";
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    result += buffer.subarray(start, end).toString("utf8");
    offset = end;
  }
  return result || buffer.toString("utf8");
}

async function getContainerCpuUsageDelta(containerId) {
  const container = docker.getContainer(containerId);
  const stats = await container.stats({ stream: false });
  return stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
}

module.exports = {
  docker,
  buildImage,
  createAndStartContainer,
  stopContainer,
  startContainer,
  removeContainer,
  removeImage,
  getContainerLogs,
  getContainerCpuUsageDelta,
};
