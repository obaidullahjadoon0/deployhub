const form = document.getElementById("deploy-form");
const buildLogSection = document.getElementById("build-log-section");
const buildLog = document.getElementById("build-log");
const buildingName = document.getElementById("building-name");
const tbody = document.getElementById("deployments-body");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const repoUrl = document.getElementById("repo-url").value.trim();
  const name = document.getElementById("app-name").value.trim();

  const res = await fetch("/api/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repoUrl, name: name || undefined }),
  });
  const data = await res.json();

  form.reset();
  watchBuild(data.id, name || repoUrl);
  refreshDeployments();
});

function watchBuild(id, label) {
  buildLogSection.hidden = false;
  buildingName.textContent = label;
  buildLog.textContent = "";

  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${protocol}://${location.host}/ws/deployments/${id}`);

  ws.onmessage = (event) => {
    const { line } = JSON.parse(event.data);
    if (line === "__DONE__") {
      ws.close();
      refreshDeployments();
      return;
    }
    buildLog.textContent += line + "\n";
    buildLog.scrollTop = buildLog.scrollHeight;
  };
}

async function refreshDeployments() {
  const res = await fetch("/api/deployments");
  const deployments = await res.json();
  tbody.innerHTML = "";

  for (const d of deployments) {
    const tr = document.createElement("tr");

    // IMPORTANT: this dashboard is served by the controller on port 4000,
    // but deployed apps are only reachable through Traefik on port 80 —
    // so this link must explicitly target port 80, not inherit whatever
    // port the dashboard itself happens to be open on.
    const appUrl = `http://${location.hostname}/apps/${d.subdomain}/`;
    const urlCell = d.status === "running"
      ? `<a href="${appUrl}" target="_blank">/apps/${d.subdomain}/</a>`
      : `<span style="color:var(--muted)">/apps/${d.subdomain}/</span>`;

    tr.innerHTML = `
      <td>${escapeHtml(d.name)}</td>
      <td>${d.subdomain}</td>
      <td>${d.build_strategy || "—"}</td>
      <td><span class="status-pill status-${d.status}">${d.status}</span></td>
      <td>${urlCell}</td>
      <td>
        ${d.status === "running" ? `<button class="secondary" data-action="stop" data-id="${d.id}">Stop</button>` : ""}
        ${d.status === "stopped" ? `<button class="secondary" data-action="start" data-id="${d.id}">Start</button>` : ""}
        <button class="secondary" data-action="redeploy" data-id="${d.id}">Redeploy</button>
        <button class="secondary danger" data-action="delete" data-id="${d.id}">Delete</button>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

tbody.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;

  const { action, id } = btn.dataset;

  if (action === "delete" && !confirm("Delete this deployment permanently?")) return;

  const methodByAction = { stop: "POST", start: "POST", redeploy: "POST", delete: "DELETE" };
  const pathByAction = {
    stop: `/api/deployments/${id}/stop`,
    start: `/api/deployments/${id}/start`,
    redeploy: `/api/deployments/${id}/redeploy`,
    delete: `/api/deployments/${id}`,
  };

  await fetch(pathByAction[action], { method: methodByAction[action] });

  if (action === "redeploy") watchBuild(id, "redeploy");
  refreshDeployments();
});

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

refreshDeployments();
setInterval(refreshDeployments, 5000); // pick up idle-reaper status changes automatically
