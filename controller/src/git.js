const fs = require("fs");
const simpleGit = require("simple-git");

/**
 * Clones a repo fresh into targetDir, wiping anything already there
 * (used both for first deploys and for redeploys pulling latest code).
 * --depth 1 keeps clones fast — we only need the current code, not history.
 */
async function cloneRepo(repoUrl, targetDir) {
  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  fs.mkdirSync(targetDir, { recursive: true });
  await simpleGit().clone(repoUrl, targetDir, ["--depth", "1"]);
}

module.exports = { cloneRepo };
