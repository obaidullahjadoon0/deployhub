# DeployHub — Your Own Mini Heroku

Paste a public GitHub repo URL. DeployHub clones it, figures out how to
containerize it automatically, builds a real Docker image, launches it,
and gives you a live URL — all through a dashboard you built yourself.

This isn't "an app running in Docker." This is a **platform that builds
and manages other Docker containers on your behalf**, talking directly to
the Docker Engine API. That distinction is the whole point of the
project.

## What actually happens when you deploy something

```
 You paste a repo URL
        |
        v
 Controller clones the repo (git)
        |
        v
 Buildpack detector inspects it:
   Dockerfile present?       -> use it as-is
   package.json present?      -> auto-generate a Node Dockerfile
   requirements.txt present?   -> auto-generate a Python Dockerfile
   otherwise                    -> auto-generate an nginx static-site Dockerfile
        |
        v
 Controller calls the Docker Engine API directly (via dockerode)
 to BUILD an image from that repo -- streaming live build output
 back to your browser over a websocket as it happens
        |
        v
 Controller calls the Docker Engine API again to CREATE + START
 a container from that image, with:
   - Traefik routing labels (so it's reachable immediately)
   - a 256MB memory limit and 0.5 CPU limit (cgroups)
        |
        v
 Traefik notices the new container's labels and starts routing
 http://localhost/apps/<subdomain>/ to it -- automatically
        |
        v
 A background "idle reaper" watches CPU usage on every running
 deployment and stops ones that have gone quiet, like Heroku's
 free-tier dyno sleeping
```

## Architecture

| Service | Role |
|---|---|
| `db` | Postgres — stores every deployment's metadata, status, and history |
| `docker-socket-proxy` | The **only** container with access to the real Docker socket — filtered to just the API calls DeployHub needs |
| `traefik` | Reverse proxy — auto-discovers deployed containers via Docker labels, no manual routing config ever needed |
| `controller` | The Node.js brain: clones repos, detects buildpacks, builds images, creates containers, streams logs, runs the idle reaper — and serves the dashboard UI itself |

## Running it

1. Install Docker Desktop.
2. ```bash
   cp .env.example .env
   docker compose up -d --build
   ```
3. Open **http://localhost:4000** — that's the DeployHub dashboard.
4. Paste any small public repo (a simple Node/Express app, a Flask app,
   or even just a folder of static HTML works great for a first test)
   and hit Deploy. Watch the build log stream live.
5. Once it says "running," click the `/apps/<subdomain>/` link — that's
   a completely separate container, built moments ago from a URL you
   pasted, being served live through Traefik.
6. Leave it alone for a few minutes and refresh the dashboard — the idle
   reaper will have stopped it automatically (adjust `IDLE_CHECKS_THRESHOLD`
   / `REAPER_INTERVAL_MS` in `.env` if you want to see this happen faster
   for a demo).
7. Check out **http://localhost:8080** — Traefik's own dashboard, showing
   the routing rules DeployHub created, live.

## Why the Docker socket is handled the way it is (worth explaining in interviews)

Giving any container direct access to `/var/run/docker.sock` effectively
gives it root access to the entire host machine — a well-known Docker
security footgun, since anyone who can talk to that socket can create a
container that mounts the host's filesystem and do anything they want.

DeployHub never does this. Only the `docker-socket-proxy` service (using
the widely-used `tecnativa/docker-socket-proxy` image) is given the real
socket, and it's configured to expose only a specific, filtered subset of
the Docker API — container and image operations needed to build and run
deployments, with `EXEC` explicitly disabled. Both the `controller` and
`traefik` talk to this filtered proxy over plain TCP, never to the real
socket. This is the same pattern real infrastructure teams use when they
need to give a service programmatic control over Docker without handing
it the keys to the entire host.

## Honest limitations (good to state up front, not hide)

- No authentication on the dashboard — anyone who can reach port 4000 can
  deploy or delete anything. A real version would add user accounts and
  per-user resource quotas.
- No HTTPS/TLS — Traefik is configured for local HTTP only here.
- The idle-detection is a simplified CPU-usage heuristic, not true
  request-based idle detection (which would require parsing Traefik's
  access logs) — documented here as a deliberate simplification, and a
  natural next feature to add.
- Only supports public repos over HTTPS (no private repo authentication).
- Subdomain routing uses path-based routing (`/apps/<name>/`) rather than
  real subdomains, since wildcard DNS behaves differently across
  operating systems — documented as a conscious, portable design choice.

## Natural extensions (great "what I'd add next" talking points)

- Real subdomain-based routing with a wildcard DNS setup
- User accounts + per-user resource quotas
- A build cache (skip rebuilding unchanged dependency layers across redeploys)
- Request-based idle detection using Traefik's access logs instead of CPU sampling
- Horizontal scaling: `docker compose run --scale` equivalent, per deployment
- A CLI (`deployhub deploy .`) alongside the web dashboard
