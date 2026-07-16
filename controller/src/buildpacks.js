/**
 * A simplified version of what Heroku calls "buildpacks": look at what's
 * in the cloned repo and figure out how to containerize it automatically,
 * without the person needing to write their own Dockerfile.
 *
 * All generated images standardize on the app listening internally on
 * port 3000 (read from the PORT environment variable), the same
 * convention Heroku itself uses — this keeps the Traefik routing logic
 * simple and consistent across every deployment.
 */

const fs = require("fs");
const path = require("path");

function fileExists(dir, filename) {
  return fs.existsSync(path.join(dir, filename));
}

function detectAndPrepare(repoDir) {
  // 1. If the repo already ships its own Dockerfile, trust it completely —
  // this is exactly what real PaaS platforms do too.
  if (fileExists(repoDir, "Dockerfile")) {
    return { strategy: "custom-dockerfile", internalPort: 3000 };
  }

  // 2. Node.js project
  if (fileExists(repoDir, "package.json")) {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, "package.json"), "utf8"));
    const hasStartScript = pkg.scripts && pkg.scripts.start;
    const startCommand = hasStartScript ? ["npm", "start"] : ["node", "index.js"];

    const dockerfile = [
      "FROM node:20-slim",
      "WORKDIR /app",
      "COPY package*.json ./",
      "RUN npm install --omit=dev",
      "COPY . .",
      "ENV PORT=3000",
      "EXPOSE 3000",
      `CMD ${JSON.stringify(startCommand)}`,
      "",
    ].join("\n");

    fs.writeFileSync(path.join(repoDir, "Dockerfile"), dockerfile);
    return { strategy: "node-buildpack", internalPort: 3000 };
  }

  // 3. Python project
  if (fileExists(repoDir, "requirements.txt")) {
    const entryFile = fileExists(repoDir, "app.py")
      ? "app.py"
      : fileExists(repoDir, "main.py")
      ? "main.py"
      : "app.py";

    const dockerfile = [
      "FROM python:3.11-slim",
      "WORKDIR /app",
      "COPY requirements.txt .",
      "RUN pip install --no-cache-dir -r requirements.txt",
      "COPY . .",
      "ENV PORT=3000",
      "EXPOSE 3000",
      `CMD ["python", "${entryFile}"]`,
      "",
    ].join("\n");

    fs.writeFileSync(path.join(repoDir, "Dockerfile"), dockerfile);
    return { strategy: "python-buildpack", internalPort: 3000 };
  }

  // 4. Fallback: treat it as a static site and serve it with nginx.
  const dockerfile = [
    "FROM nginx:alpine",
    "COPY . /usr/share/nginx/html",
    "EXPOSE 80",
    "",
  ].join("\n");

  fs.writeFileSync(path.join(repoDir, "Dockerfile"), dockerfile);
  return { strategy: "static-buildpack", internalPort: 80 };
}

module.exports = { detectAndPrepare };
