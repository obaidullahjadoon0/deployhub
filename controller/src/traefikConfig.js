/**
 * Traefik's Docker-label auto-discovery (the original design) turned out
 * to be incompatible with this environment's Docker Desktop setup. This
 * module replaces that entirely using Traefik's FILE provider instead:
 * we just write a small YAML file per deployment into a folder Traefik
 * is watching (`--providers.file.directory` + `--providers.file.watch=true`
 * in docker-compose.yml). No Docker API access is needed for routing at
 * all — Traefik picks up file changes within a second or two on its own.
 *
 * The container we're routing to is reachable at `http://<container-name>:<port>`
 * because Traefik and every deployed app container share the same
 * `deployhub-apps` Docker network, and Docker's built-in DNS resolves
 * container names to their internal IP automatically within that network.
 */

const fs = require("fs");
const path = require("path");

const DYNAMIC_DIR = process.env.TRAEFIK_DYNAMIC_DIR || "/app/traefik-dynamic";

function configPathFor(subdomain) {
  return path.join(DYNAMIC_DIR, `${subdomain}.yml`);
}

function writeRouteConfig({ subdomain, containerName, internalPort }) {
  const routerName = `deployhub-${subdomain}`;

  const yaml = `
http:
  routers:
    ${routerName}:
      rule: "PathPrefix(\`/apps/${subdomain}\`)"
      service: ${routerName}
      middlewares:
        - ${routerName}-strip
  middlewares:
    ${routerName}-strip:
      stripPrefix:
        prefixes:
          - "/apps/${subdomain}"
  services:
    ${routerName}:
      loadBalancer:
        servers:
          - url: "http://${containerName}:${internalPort}"
`.trimStart();

  fs.mkdirSync(DYNAMIC_DIR, { recursive: true });
  fs.writeFileSync(configPathFor(subdomain), yaml);
}

function removeRouteConfig(subdomain) {
  const filePath = configPathFor(subdomain);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

module.exports = { writeRouteConfig, removeRouteConfig };
