# Durable NUTS + Durable Object RPC Bridge

A companion **NUTS 3.3.3** (*Neil's Unix Talk Server*) world compiled to standalone WebAssembly and hosted in a second SQLite-backed Cloudflare Durable Object (`NutsDurableObject`), bridged live to `GameWorld` (LambdaMOO) over **Durable Object RPC**.

While `GameWorld` demonstrates native TCP ingress and full-world LambdaMOO checkpointing, `NutsDurableObject` demonstrates a second stateful Wasm world running inside the same Worker — with **dirty-tracked incremental SQLite persistence** and **bidirectional Durable Object-to-Durable Object RPC** requiring zero modifications to `LambdaCore-17May04.db`.

## Architecture

![Durable MOO and Durable NUTS architecture](docs/nuts-architecture.svg)

### Cloudflare Services & Primitives Used

| Cloudflare Service | Role in Durable NUTS |
| --- | --- |
| **[Cloudflare Workers](https://developers.cloudflare.com/workers/)** | Single Worker entrypoint (`src/index.ts`) routing `/` & `/ws` to `GameWorld`, `/nuts/ws` & `/nuts/status` to `NutsDurableObject`, and static UI routes to `ASSETS`. |
| **[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)** | Serves both browser terminals (`/` Rioterm for LambdaMOO, `/nuts` VT220/Win3.11 CRT for NUTS) with strict CSP headers (`src/http.ts`). |
| **[Durable Objects](https://developers.cloudflare.com/durable-objects/)** | Two independent single-threaded stateful actors (`GAME_WORLD` and `NUTS_WORLD`), each keeping its live Wasm heap and active WebSocket sessions in memory. |
| **[Durable Object RPC](https://developers.cloudflare.com/durable-objects/best-practices/create-durable-object-stubs-and-send-requests/)** | Direct typed method calls between `GameWorld` and `NutsDurableObject` (`relayFromMoo`, `sendSmailFromMoo`, `getBridgePresence`, `relayFromNuts`, `getMooPresence`) — no HTTP serialization boilerplate or external pub/sub queue required. |
| **[Durable Object SQLite Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)** | `NutsDurableObject` uses a `nuts_vfs` SQLite table (`path TEXT PRIMARY KEY, content BLOB, updated_at INTEGER`). On cold start, all files hydrate into Wasm memory; on each mutation, only dirty/deleted files flush atomically via `ctx.storage.transactionSync()`. |
| **[Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)** | Schedules a 60-second `alarm()` tick (`nuts_tick`) only while clients are connected to enforce login/idle timeouts; deletes the alarm when idle so the Durable Object scales to zero. |
| **[WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)** | Same-origin `WebSocketPair` on `/nuts/ws` carrying raw terminal byte frames and lightweight JSON control frames (`ping`/`pong`), using standard non-hibernating sockets so the live Wasm runtime stays resident. |
| **[WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/)** | Standalone C11 Emscripten reactor (`nuts-wasm/dist/nuts.wasm`, ~55 KiB) exporting virtualized ring-buffered sockets, dirty-tracked VFS hooks, and a cross-world bridge event ring. |

## How the Runtime Works

### 1. Virtualized Sockets & Dirty-Tracked VFS (`nuts-wasm/`)

Classic NUTS 3.3.3 relied on POSIX `select()`, raw TCP file descriptors, and direct `fopen()`/`fprintf()` calls on flat files (`userfiles/`, `roomfiles/`, `mailfiles/`, `config`). To run deterministically in a Durable Object:

- **`nuts_sock.c`** replaces POSIX sockets with bounded per-client RX/TX ring buffers (`nuts_rx` / `nuts_tx_pop`), CRLF normalization, and NUTS tilde colour rendering (`~OL`, `~FR`, `~FG`, `~FY`, `~FT`, `~FM`, `~FW`, `~RS`).
- **`nuts_vfs.c`** provides an in-memory flat-file VFS with per-entry `dirty` and `deleted` flags. After each input frame or alarm tick, `NutsDurableObject.persistDirtyVfs()` harvests only the mutated paths and upserts/deletes them inside a single `transactionSync()` SQLite transaction.
- **`nuts333.c`** implements classic NUTS 3.3.3 talker commands (`.who`, `.map`, `.go`, `.look`, `.examine`, `.tell`, `.shout`, `.smail`/`.rmail`/`.from`/`.dmail`, `.read`/`.write`/`.wipe`, `.topic`, `.desc`, `.passwd`, `.colour`, `.afk`, `.promote`/`.demote`/`.muzzle`/`.boot`, `.moo`, `.moowho`) plus an outbound JSON bridge event ring (`nuts_bridge_pop`).

### 2. Cross-World Durable Object RPC Bridge (`src/bridge.ts`)

Both Durable Objects communicate directly through their stub bindings (`env.NUTS_WORLD` and `env.GAME_WORLD`):

- **LambdaMOO → NUTS (`GameWorld` intercepts before/after `moo_input`):**
  - `@nuts <message>` — relays directly to NUTS room `ua` (*Aveiro — Ria & MOO Bridge*) via `NUTS_WORLD.relayFromMoo(...)`.
  - `@smail <user> <message>` — queues a persistent NUTS `.smail` via `NUTS_WORLD.sendSmailFromMoo(...)` (persisted to `nuts_vfs` SQLite and immediately announces to the user if online).
  - `@nutswho` — queries `NUTS_WORLD.getBridgePresence()` and prints online NUTS users.
  - `"<message>` or `say <message>` — executes normally in LambdaMOO and passively mirrors ambient speech into NUTS room `ua`.
- **NUTS → LambdaMOO (`NutsDurableObject` drains `popBridgeEvents()`):**
  - `.moo <message>` — relays from any NUTS room to all connected LambdaMOO players via `GAME_WORLD.relayFromNuts(...)`.
  - `.moowho` — queries `GAME_WORLD.getMooPresence()` and displays connected TCP/WebSocket MOO players.
  - Speaking, emoting, joining, or leaving in room `ua` (or `.shout` from any room) emits a bridge event relayed to LambdaMOO.
  - Injected messages (`nuts_bridge_inject`) write directly to user TX buffers without re-emitting bridge events, preventing echo loops.

### 3. Default World Map & Web Terminal (`/nuts`)

The default 4-room topology nods to Portugal's 1990s academic **RCCN / FCCN** network and talker heritage:

| Room | Description |
| --- | --- |
| `rccn` | Backbone RCCN / FCCN Gateway (default landing room) |
| `ist` | Alameda — Terminal SunOS, Instituto Superior Técnico |
| `ua` | Aveiro — Ria & MOO Bridge, Universidade de Aveiro (live bridge to LambdaMOO) |
| `lnec` | Eden — O Primeiro Talker, 1992 (LNEC) |

Open `/nuts` in a browser for a zero-dependency direct-typing terminal with a stateful streaming ANSI/tilde parser (`web/nuts-crt.js`), bundled public-domain `Glass_TTY_VT220.ttf`, and a toggle between a **DEC VT220** (*CIIST Dungeon*) frame and a **Windows 3.11 / Trumpet Winsock** desktop.

## Run Locally

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

- **LambdaMOO web terminal:** `http://127.0.0.1:8787/` (or `telnet 127.0.0.1 7777`)
- **NUTS 3.3.3 web terminal:** `http://127.0.0.1:8787/nuts`
- **NUTS JSON status:** `http://127.0.0.1:8787/nuts/status`

Try opening `/` and `/nuts` side by side:
1. On `/`, log in with `connect wizard`.
2. On `/nuts`, pick any handle and password, then type `.go ua`.
3. Type `"hello from MOO` or `@nuts hello` on `/`, and `.moo hello from NUTS` or `.moowho` on `/nuts`.

## Build and Check

The prebuilt `nuts-wasm/dist/nuts.wasm` binary is checked in. Rebuilding it uses local `emcc` if available or falls back to Docker (`emscripten/emsdk:4.0.15`):

```sh
pnpm run build:nuts-wasm
pnpm run build:web
pnpm run types
pnpm run check
pnpm run check:worker
```

Native C unit tests can also be run directly with a host C11 compiler:

```sh
make -C nuts-wasm test-native
```

## Deploy

No additional configuration beyond `wrangler.jsonc` is required — `wrangler deploy` applies migration `v2` (`new_sqlite_classes: ["NutsDurableObject"]`) and deploys both Durable Objects together:

```sh
pnpm run deploy
```

## Layout

- `nuts-wasm/`: C11 NUTS 3.3.3 Wasm core (`nuts333.c`, `nuts_sock.c`, `nuts_vfs.c`, `nuts_wasm.c`), ASCII login banner, native C test, and prebuilt `dist/nuts.wasm`.
- `src/bridge.ts`: Shared cross-world RPC types, MOO bridge command parser, and message formatters.
- `src/nuts/wasm-runtime.ts`: Typed TypeScript wrapper over `nuts.wasm` exports and dirty-VFS harvesting.
- `src/nuts/durable-object.ts`: `NutsDurableObject` (WebSocket `/nuts/ws`, `/nuts/status`, SQLite `nuts_vfs`, Alarms, DO RPC).
- `web/nuts.html`, `web/nuts-crt.js`, `web/nuts-crt.css`: Browser terminal for `/nuts` (streaming ANSI/tilde parser + VT220 / Win 3.11 modes).
- `scripts/build-nuts-wasm.sh`, `scripts/smoke-nuts-wasm.mjs`: Reproducible Wasm build and persistence/bridge smoke test.
