/**
 * A minimal publish/subscribe hub so build-log lines produced deep inside
 * the deployment logic (docker.js's buildImage callback) can reach
 * whichever websocket clients are currently watching that specific
 * deployment's log view in the dashboard.
 */

const subscribers = new Map(); // deploymentId -> Set of ws connections

function subscribe(deploymentId, ws) {
  if (!subscribers.has(deploymentId)) {
    subscribers.set(deploymentId, new Set());
  }
  subscribers.get(deploymentId).add(ws);

  ws.on("close", () => {
    const set = subscribers.get(deploymentId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) subscribers.delete(deploymentId);
    }
  });
}

function publish(deploymentId, line) {
  const set = subscribers.get(deploymentId);
  if (!set) return;
  for (const ws of set) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ line }));
    }
  }
}

module.exports = { subscribe, publish };
