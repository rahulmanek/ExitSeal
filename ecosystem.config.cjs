const fs = require("node:fs");
const path = require("node:path");

function loadDotEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

const fileEnv = loadDotEnv(path.resolve(__dirname, ".env"));
const sharedEnv = {
  ...fileEnv,
  NODE_ENV: "production",
  PG_POOL_MAX: fileEnv.PG_POOL_MAX || "5",
};

const standaloneServer = path.resolve(
  __dirname,
  "apps/web/.next/standalone/apps/web/server.js"
);
const useStandalone = fs.existsSync(standaloneServer);

module.exports = {
  apps: [
    {
      name: "exitseal-web",
      cwd: useStandalone ? path.dirname(standaloneServer) : __dirname,
      script: useStandalone ? standaloneServer : "./node_modules/.bin/next",
      args: useStandalone ? "" : "start --hostname 127.0.0.1",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 10,
      min_uptime: "5s",
      env: {
        ...sharedEnv,
        HOSTNAME: process.env.HOSTNAME || "127.0.0.1",
        PORT: process.env.PORT || fileEnv.PORT || "3000",
      },
    },
    {
      name: "exitseal-worker",
      cwd: __dirname,
      script: "./apps/worker/dist/index.mjs",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 10,
      min_uptime: "5s",
      env: sharedEnv,
    },
  ],
};
