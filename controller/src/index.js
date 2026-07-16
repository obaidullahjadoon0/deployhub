const express = require("express");
const cors = require("cors");
const path = require("path");
const http = require("http");
const { WebSocketServer } = require("ws");
const { URL } = require("url");

const deploymentsRouter = require("./routes/deployments");
const logBus = require("./logBus");
const { startReaper } = require("./reaper");

const PORT = process.env.PORT || 4000;

const app = express();
app.use(cors());
app.use(express.json());

// Serve the dashboard's static frontend (HTML/CSS/JS) directly from this
// same service — keeps the whole project to a small, easy-to-run set of
// containers instead of needing a separate frontend service.
app.use(express.static(path.join(__dirname, "..", "public")));

app.use("/api", deploymentsRouter);

app.get("/api/health", (req, res) => res.json({ status: "ok" }));

const server = http.createServer(app);

// Websocket endpoint for live build-log streaming:
// ws://.../ws/deployments/<id>
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (request, socket, head) => {
  const { pathname } = new URL(request.url, `http://${request.headers.host}`);
  const match = pathname.match(/^\/ws\/deployments\/([a-f0-9-]+)$/);

  if (!match) {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    logBus.subscribe(match[1], ws);
  });
});

server.listen(PORT, () => {
  console.log(`DeployHub controller listening on port ${PORT}`);
  startReaper();
});
