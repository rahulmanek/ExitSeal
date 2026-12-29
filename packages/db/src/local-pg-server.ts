import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

export interface LocalPgServerHandle {
  db: PGlite;
  server: PGLiteSocketServer;
  proxy: net.Server;
  port: number;
  databaseUrl: string;
  stop: () => Promise<void>;
}

/**
 * Serializes complete Postgres wire-protocol query/transaction cycles (`Startup` or `Parse..Sync`
 * until `ReadyForQuery` with status `'I'` Idle) across multiple concurrent TCP connections.
 * Prevents `@electric-sql/pglite-socket` from interleaving unnamed prepared statements (`""`)
 * or concurrent transactions across pooled connections or separate processes (`web` + `worker`).
 */
function createWireTurnSerializer(backendPort: number, listenPort: number): Promise<net.Server> {
  let busy = false;
  const waitQueue: Array<() => void> = [];

  const acquireTurn = (): Promise<void> => {
    if (!busy) {
      busy = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => waitQueue.push(resolve));
  };

  const releaseTurn = () => {
    const next = waitQueue.shift();
    if (next) {
      next();
    } else {
      busy = false;
    }
  };

  const proxy = net.createServer((clientSocket) => {
    clientSocket.setNoDelay(true);
    const backendSocket = net.connect({ host: "127.0.0.1", port: backendPort });
    backendSocket.setNoDelay(true);

    let hasTurn = false;
    let acquiring = false;
    let handshakeDone = false;
    let pendingFromClient: Buffer[] = [];
    let backendParseBuf = Buffer.alloc(0);
    let awaitingStartupReply = false;

    const flushClientBuffer = () => {
      if (!hasTurn || pendingFromClient.length === 0) return;
      for (const chunk of pendingFromClient) {
        backendSocket.write(chunk);
      }
      pendingFromClient = [];
    };

    const ensureTurnAndFlush = async () => {
      if (hasTurn) {
        flushClientBuffer();
        return;
      }
      if (acquiring) return;
      acquiring = true;
      await acquireTurn();
      acquiring = false;
      if (clientSocket.destroyed || backendSocket.destroyed) {
        releaseTurn();
        return;
      }
      hasTurn = true;
      flushClientBuffer();
    };

    const handleClientData = (chunk: Buffer) => {
      // Handle PostgreSQL SSLRequest (8 bytes, code 80877103) immediately without acquiring query lock
      if (!handshakeDone && !awaitingStartupReply && chunk.length === 8) {
        const len = chunk.readInt32BE(0);
        const code = chunk.readInt32BE(4);
        if (len === 8 && (code === 80877103 || code === 80877104)) {
          clientSocket.write(Buffer.from("N"));
          return;
        }
      }

      // Terminate message ('X', 4-byte len 4)
      if (chunk.length === 5 && chunk[0] === 0x58 && chunk.readInt32BE(1) === 4) {
        backendSocket.end(chunk);
        return;
      }

      if (!handshakeDone) {
        awaitingStartupReply = true;
      }
      pendingFromClient.push(chunk);
      void ensureTurnAndFlush();
    };

    backendSocket.on("connect", () => {
      clientSocket.on("data", handleClientData);
    });

    backendSocket.on("data", (chunk: Buffer) => {
      if (!clientSocket.destroyed) {
        clientSocket.write(chunk);
      }
      if (!hasTurn) return;

      backendParseBuf = Buffer.concat([backendParseBuf, chunk]);
      let offset = 0;
      let sawIdleReady = false;

      while (backendParseBuf.length - offset >= 5) {
        const msgType = backendParseBuf[offset]!;
        const msgLen = backendParseBuf.readInt32BE(offset + 1);
        const totalLen = 1 + msgLen;
        if (backendParseBuf.length - offset < totalLen) {
          break;
        }
        // 'Z' (0x5a) ReadyForQuery: status byte is 'I' (0x49), 'T' (0x54), or 'E' (0x45)
        if (msgType === 0x5a && msgLen === 5) {
          const txStatus = backendParseBuf[offset + 5];
          if (txStatus === 0x49) {
            sawIdleReady = true;
            handshakeDone = true;
            awaitingStartupReply = false;
          }
        }
        offset += totalLen;
      }

      if (offset > 0) {
        backendParseBuf = backendParseBuf.subarray(offset);
      }

      if (sawIdleReady && pendingFromClient.length === 0) {
        hasTurn = false;
        releaseTurn();
      }
    });

    const cleanup = () => {
      if (hasTurn) {
        hasTurn = false;
        releaseTurn();
      }
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!backendSocket.destroyed) backendSocket.destroy();
    };

    clientSocket.on("error", cleanup);
    clientSocket.on("close", cleanup);
    backendSocket.on("error", cleanup);
    backendSocket.on("close", cleanup);
  });

  return new Promise((resolve, reject) => {
    proxy.on("error", reject);
    proxy.listen(listenPort, "127.0.0.1", () => resolve(proxy));
  });
}

export async function startLocalPgServer(options?: {
  dataDir?: string;
  port?: number;
  registerSignals?: boolean;
}): Promise<LocalPgServerHandle> {
  const dataDir = path.resolve(
    options?.dataDir ?? process.env.PGLITE_DATA_DIR ?? "./data/pgdata"
  );
  const port = options?.port ?? Number(process.env.PGLITE_PORT ?? 5433);

  fs.mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create({ dataDir });
  const server = new PGLiteSocketServer({
    db,
    host: "127.0.0.1",
    port: 0, // ephemeral internal backend port behind wire-turn serializer
    maxConnections: 64,
  });

  await server.start();
  const internalConn = server.getServerConn(); // "127.0.0.1:<port>"
  const internalPort = Number(internalConn.split(":")[1]);
  const proxy = await createWireTurnSerializer(internalPort, port);

  const databaseUrl = `postgres://postgres:postgres@127.0.0.1:${port}/offboard`;

  const stop = async () => {
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await server.stop();
    await db.close();
  };

  if (options?.registerSignals !== false) {
    console.log(
      `[pglite] PostgreSQL wire-protocol server listening on 127.0.0.1:${port} (dataDir=${dataDir})`
    );
    const shutdown = async () => {
      console.log("[pglite] Shutting down...");
      await stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }

  return { db, server, proxy, port, databaseUrl, stop };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startLocalPgServer().catch((err) => {
    console.error("[pglite] Failed to start:", err);
    process.exit(1);
  });
}
