import { DurableObject } from "cloudflare:workers";
import {
  formatMooPresenceForNuts,
  type NutsBridgeEvent,
  type NutsPresenceSnapshot,
} from "../bridge";
import { validateWebSocketRequest } from "../http";
import { NutsWasmRuntime } from "./wasm-runtime";

const TICK_INTERVAL_MS = 60_000;
const MAX_WS_FRAME_BYTES = 8192;

interface WebClientSession {
  clientId: number;
  socket: WebSocket;
  closed: boolean;
}

export class NutsDurableObject extends DurableObject<Env> {
  private runtime!: NutsWasmRuntime;
  private readonly ready: Promise<void>;
  private readonly webClients = new Map<number, WebClientSession>();
  private readonly encoder = new TextEncoder();
  private nextClientId = 1;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => this.initialize());
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/nuts/status") {
      await this.ready;
      const users = this.runtime.getUsers();
      return Response.json({
        server: "NUTS 3.3.3-wasm",
        network: "RCCN/FCCN 1996",
        connections: this.webClients.size,
        users,
      });
    }

    if (url.pathname === "/nuts/ws") {
      const invalid = validateWebSocketRequest(request);
      if (invalid) return invalid;
      await this.ready;
      return this.acceptWebClient();
    }

    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    await this.ready;
    this.runtime.tick(Math.floor(Date.now() / 1000));
    this.persistDirtyVfs();
    this.flushAllOutputs();
    this.dispatchBridgeEvents();
    this.scheduleNextTick();
  }

  /** Durable Object RPC: relay speech from LambdaMOO into NUTS ('ua' or '*'). */
  async relayFromMoo(
    roomName: string,
    sender: string,
    text: string,
    isEmote = false,
  ): Promise<number> {
    await this.ready;
    this.runtime.tick(Math.floor(Date.now() / 1000));
    const delivered = this.runtime.bridgeInject(roomName, sender, text, isEmote);
    this.flushAllOutputs();
    return delivered;
  }

  /** Durable Object RPC: queue a persistent store-and-forward NUTS .smail from LambdaMOO. */
  async sendSmailFromMoo(sender: string, targetUser: string, text: string): Promise<boolean> {
    await this.ready;
    this.runtime.tick(Math.floor(Date.now() / 1000));
    const queued = this.runtime.bridgeSmail(sender, targetUser, text);
    if (queued) {
      this.persistDirtyVfs();
      this.flushAllOutputs();
    }
    return queued;
  }

  /** Durable Object RPC: return online NUTS users for LambdaMOO @nutswho. */
  async getBridgePresence(): Promise<NutsPresenceSnapshot> {
    await this.ready;
    return {
      users: this.runtime.getUsers(),
    };
  }

  private async initialize(): Promise<void> {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS nuts_vfs (
        path TEXT PRIMARY KEY,
        content BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.runtime = await NutsWasmRuntime.create();

    const rows = this.ctx.storage.sql
      .exec<{ path: string; content: ArrayBuffer }>("SELECT path, content FROM nuts_vfs")
      .toArray();
    for (const row of rows) {
      this.runtime.importVfsFile(row.path, new Uint8Array(row.content));
    }

    this.runtime.init();
    this.runtime.tick(Math.floor(Date.now() / 1000));
    this.persistDirtyVfs();
  }

  private acceptWebClient(): Response {
    const [client, server] = Object.values(new WebSocketPair());
    server.binaryType = "arraybuffer";
    server.accept();

    const clientId = this.nextClientId++;
    const session: WebClientSession = { clientId, socket: server, closed: false };
    this.webClients.set(clientId, session);

    if (!this.runtime.connect(clientId, "web-crt")) {
      this.webClients.delete(clientId);
      server.close(1013, "Talker is full");
      return new Response(null, { status: 101, webSocket: client });
    }

    server.addEventListener("message", (event) => {
      if (session.closed) return;
      try {
        if (event.data instanceof ArrayBuffer) {
          if (event.data.byteLength > MAX_WS_FRAME_BYTES) {
            this.closeWebSession(session, 1009, "Input frame too large");
            return;
          }
          this.handleWebBytes(session, new Uint8Array(event.data));
        } else if (typeof event.data === "string") {
          if (event.data.length > MAX_WS_FRAME_BYTES) {
            this.closeWebSession(session, 1009, "Input frame too large");
            return;
          }
          if (event.data.startsWith("{")) {
            this.handleWebControl(session, event.data);
          } else {
            this.handleWebBytes(session, this.encoder.encode(event.data));
          }
        }
      } catch {
        this.closeWebSession(session, 1011, "Session error");
      }
    });

    server.addEventListener("close", () => this.cleanupWebSession(session));
    server.addEventListener("error", () => this.cleanupWebSession(session));

    this.persistDirtyVfs();
    this.flushAllOutputs();
    this.scheduleNextTick();

    return new Response(null, { status: 101, webSocket: client });
  }

  private handleWebControl(session: WebClientSession, rawJson: string): void {
    try {
      const parsed = JSON.parse(rawJson) as { type?: string };
      if (parsed.type === "ping") {
        session.socket.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      }
    } catch {
      // Ignore malformed control frames
    }
  }

  private handleWebBytes(session: WebClientSession, bytes: Uint8Array): void {
    this.runtime.tick(Math.floor(Date.now() / 1000));
    this.runtime.rx(session.clientId, bytes);
    this.persistDirtyVfs();
    this.flushAllOutputs();
    this.dispatchBridgeEvents();
  }

  private flushAllOutputs(): void {
    for (const session of [...this.webClients.values()]) {
      if (session.closed) continue;
      const bytes = this.runtime.txPopAll(session.clientId);
      if (bytes.byteLength > 0) {
        try {
          session.socket.send(bytes);
        } catch {
          this.cleanupWebSession(session);
          continue;
        }
      }
      if (this.runtime.isClientClosed(session.clientId)) {
        this.closeWebSession(session, 1000, "Session ended");
      }
    }
  }

  private persistDirtyVfs(): void {
    const dirty = this.runtime.harvestDirtyFiles();
    if (dirty.length === 0) return;

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      for (const file of dirty) {
        if (file.data === null) {
          this.ctx.storage.sql.exec("DELETE FROM nuts_vfs WHERE path = ?", file.path);
        } else {
          this.ctx.storage.sql.exec(
            `INSERT INTO nuts_vfs (path, content, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
            file.path,
            file.data,
            now,
          );
        }
      }
    });
  }

  private closeWebSession(session: WebClientSession, code: number, reason: string): void {
    if (session.closed) return;
    try {
      session.socket.close(code, reason);
    } catch {
      // Socket already closed
    }
    this.cleanupWebSession(session);
  }

  private cleanupWebSession(session: WebClientSession): void {
    if (session.closed) return;
    session.closed = true;
    this.webClients.delete(session.clientId);
    this.runtime.disconnect(session.clientId);
    this.persistDirtyVfs();
    this.flushAllOutputs();
    this.dispatchBridgeEvents();
    this.scheduleNextTick();
  }

  private dispatchBridgeEvents(): void {
    const events = this.runtime.popBridgeEvents();
    if (events.length === 0 || !this.env?.GAME_WORLD) return;

    const gameWorld = this.env.GAME_WORLD.getByName("default");
    for (const event of events) {
      if (event.kind === "moowho") {
        this.ctx.waitUntil(this.handleMooWhoRequest(event));
      } else {
        this.ctx.waitUntil(gameWorld.relayFromNuts(event).catch(() => {}));
      }
    }
  }

  private async handleMooWhoRequest(event: NutsBridgeEvent): Promise<void> {
    try {
      const snapshot = await this.env.GAME_WORLD.getByName("default").getMooPresence();
      const text = formatMooPresenceForNuts(snapshot);
      if (this.runtime.bridgeNotice(event.client_id, text)) {
        this.flushAllOutputs();
      }
    } catch {
      if (this.runtime.bridgeNotice(event.client_id, "~FR[MOO Bridge] LambdaMOO unavailable.~RS\n")) {
        this.flushAllOutputs();
      }
    }
  }

  private scheduleNextTick(): void {
    if (this.webClients.size === 0) {
      this.ctx.waitUntil(this.ctx.storage.deleteAlarm());
    } else {
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + TICK_INTERVAL_MS));
    }
  }
}
