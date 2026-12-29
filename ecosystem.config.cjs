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
};

module.exports = {
  apps: [
    {
      name: "exitseal-web",
      cwd: __dirname,
      script: "pnpm",
      args: "start:web",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 10,
      min_uptime: "5s",
      env: {
        ...sharedEnv,
        PORT: fileEnv.PORT || "3000",
      },
    },
    {
      name: "exitseal-worker",
      cwd: __dirname,
      script: "pnpm",
      args: "start:worker",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 10,
      min_uptime: "5s",
      env: sharedEnv,
    },
  ],
};
