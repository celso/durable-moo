import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WASI } from "node:wasi";

const wasmBytes = await readFile(new URL("../nuts-wasm/dist/nuts.wasm", import.meta.url));
const module = await WebAssembly.compile(wasmBytes);

console.log("nuts.wasm imports:", WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`));

async function createNutsRuntime(initialVfs = new Map()) {
  const wasi = new WASI({ version: "preview1" });
  const imports = wasi.getImportObject();
  imports.env = {
    emscripten_notify_memory_growth() {},
  };
  const instance = await WebAssembly.instantiate(module, imports);
  wasi.initialize(instance);

  const exports = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function mem() {
    return new Uint8Array(exports.memory.buffer);
  }

  function withCString(str, fn) {
    const bytes = encoder.encode(str);
    const ptr = exports.nuts_alloc(bytes.length + 1);
    const view = new Uint8Array(exports.memory.buffer, ptr, bytes.length + 1);
    view.set(bytes);
    view[bytes.length] = 0;
    try {
      return fn(ptr);
    } finally {
      exports.nuts_free(ptr);
    }
  }

  function withBytes(bytes, fn) {
    const ptr = exports.nuts_alloc(bytes.length || 1);
    if (bytes.length > 0) {
      new Uint8Array(exports.memory.buffer, ptr, bytes.length).set(bytes);
    }
    try {
      return fn(ptr, bytes.length);
    } finally {
      exports.nuts_free(ptr);
    }
  }

  function readCString(ptr) {
    const bytes = mem();
    let end = ptr;
    while (bytes[end] !== 0) end++;
    return decoder.decode(bytes.subarray(ptr, end));
  }

  for (const [path, data] of initialVfs.entries()) {
    withCString(path, (pPtr) =>
      withBytes(data, (dPtr, len) => exports.nuts_vfs_import_file(pPtr, dPtr, len)),
    );
  }

  assert.equal(exports.nuts_init(), 1);
  assert.equal(exports.nuts_tick(1_700_000_000), 1);

  function connect(clientId, label) {
    return withCString(label, (lPtr) => exports.nuts_connect(clientId, lPtr));
  }

  function rx(clientId, text) {
    const bytes = encoder.encode(text);
    return withBytes(bytes, (ptr, len) => exports.nuts_rx(clientId, ptr, len));
  }

  function popTx(clientId) {
    const out = [];
    const bufPtr = exports.nuts_alloc(4096);
    try {
      for (;;) {
        const n = exports.nuts_tx_pop(clientId, bufPtr, 4096);
        if (n <= 0) break;
        out.push(decoder.decode(new Uint8Array(exports.memory.buffer, bufPtr, n)));
      }
    } finally {
      exports.nuts_free(bufPtr);
    }
    return out.join("");
  }

  function harvestDirty(vfsMap) {
    const count = exports.nuts_vfs_get_dirty_count();
    for (let i = 0; i < count; i++) {
      const path = readCString(exports.nuts_vfs_get_dirty_path(i));
      const size = exports.nuts_vfs_get_dirty_size(i);
      if (size < 0) {
        vfsMap.delete(path);
      } else {
        const dataPtr = exports.nuts_vfs_get_dirty_data(i);
        vfsMap.set(path, new Uint8Array(exports.memory.buffer.slice(dataPtr, dataPtr + size)));
      }
    }
    exports.nuts_vfs_flush_dirty();
    return count;
  }

  function popBridgeEvents() {
    const events = [];
    const ptr = exports.nuts_alloc(1024);
    try {
      for (;;) {
        const n = exports.nuts_bridge_pop(ptr, 1024);
        if (n <= 0) break;
        events.push(JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, ptr, n))));
      }
    } finally {
      exports.nuts_free(ptr);
    }
    return events;
  }

  function bridgeInject(room, sender, text, isEmote = false) {
    return withCString(room, (rPtr) =>
      withCString(sender, (sPtr) =>
        withCString(text, (tPtr) => exports.nuts_bridge_inject(rPtr, sPtr, tPtr, isEmote ? 1 : 0)),
      ),
    );
  }

  function bridgeSmail(sender, target, text) {
    return withCString(sender, (sPtr) =>
      withCString(target, (uPtr) =>
        withCString(text, (tPtr) => exports.nuts_bridge_smail(sPtr, uPtr, tPtr)),
      ),
    );
  }

  function usersJson() {
    const ptr = exports.nuts_alloc(8192);
    try {
      const n = exports.nuts_users_json(ptr, 8192);
      return JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, ptr, n)));
    } finally {
      exports.nuts_free(ptr);
    }
  }

  return {
    exports,
    connect,
    rx,
    popTx,
    harvestDirty,
    popBridgeEvents,
    bridgeInject,
    bridgeSmail,
    usersJson,
  };
}

const persistedVfs = new Map();
const rt = await createNutsRuntime(persistedVfs);

// 1. Web client connects, registers, explores RCCN rooms
assert.equal(rt.connect(1, "web-crt"), 1);
const banner = rt.popTx(1);
assert.match(banner, /Um mundo para descobrir/);
assert.match(banner, /cyberia/);
assert.match(banner, /Give me a name:/);

rt.rx(1, "celso\n");
assert.match(rt.popTx(1), /Choose a password/);
rt.rx(1, "aveiro95\n");
const loginOut = rt.popTx(1);
assert.match(loginOut, /\[ rccn \] Backbone RCCN \/ FCCN Gateway/);

rt.rx(1, ".map\n");
const mapOut = rt.popTx(1);
for (const room of ["rccn", "ist", "ua", "lnec"]) {
  assert.match(mapOut, new RegExp(`\\b${room}\\b`), `missing room ${room}`);
}

// 2. Move to Aveiro MOO Bridge room ('ua'), post to board, send .smail to second user
rt.rx(1, ".go ua\n");
assert.match(rt.popTx(1), /\[ ua \] Aveiro/);

assert.equal(rt.connect(2, "web-crt"), 1);
rt.popTx(2);
rt.rx(2, "alice\n");
rt.popTx(2);
rt.rx(2, "lisboa96\n");
rt.popTx(2);
rt.exports.nuts_disconnect(2);

rt.rx(1, ".smail alice Ola da Ria de Aveiro!\n");
assert.match(rt.popTx(1), /\.smail queued for alice/);

const dirtyCount = rt.harvestDirty(persistedVfs);
assert.ok(dirtyCount > 0, "VFS should report dirty files");
assert.ok(persistedVfs.has("userfiles/celso.D"), "celso profile persisted");
assert.ok(persistedVfs.has("userfiles/alice.D"), "alice profile persisted");
assert.ok(persistedVfs.has("mailfiles/alice.M"), "smail persisted");

// 3. Cold-start a fresh WASM instance from persisted VFS and verify restore + cross-world bridge
const rt2 = await createNutsRuntime(persistedVfs);
assert.equal(rt2.connect(10, "web-crt"), 1);
rt2.popTx(10);
rt2.rx(10, "alice\n");
assert.match(rt2.popTx(10), /Give me a password:/);
rt2.rx(10, "lisboa96\n");
const restoredOut = rt2.popTx(10);
assert.match(restoredOut, /Welcome back, alice!/);
assert.match(restoredOut, /1 unread \.smail message/);

rt2.rx(10, ".rmail\n");
assert.match(rt2.popTx(10), /Ola da Ria de Aveiro!/);

// 4. Cross-world LambdaMOO <-> NUTS bridge hooks
rt2.rx(10, ".go ua\n");
rt2.popTx(10);
const joinEvents = rt2.popBridgeEvents();
assert.ok(joinEvents.some((e) => e.kind === "join" && e.room === "ua" && e.sender === "alice"));

rt2.rx(10, "Ola LambdaMOO!\n");
const speechEvents = rt2.popBridgeEvents();
assert.ok(speechEvents.some((e) => e.kind === "say" && e.room === "ua" && e.sender === "alice"));

rt2.rx(10, ".moo Hello from NUTS!\n");
const mooEvents = rt2.popBridgeEvents();
assert.ok(mooEvents.some((e) => e.kind === "moo" && e.sender === "alice" && e.text === "Hello from NUTS!"));

// LambdaMOO relays into 'ua' -> delivered without echo loop
assert.equal(rt2.bridgeInject("ua", "Wizard", "Ola de Aveiro LambdaMOO!", false), 1);
const mooRelayOut = rt2.popTx(10);
assert.match(mooRelayOut, /\[MOO\] Wizard says:.*Ola de Aveiro LambdaMOO!/);
assert.equal(rt2.popBridgeEvents().length, 0, "injected MOO messages must not re-emit to bridge");

// LambdaMOO queues .smail -> persisted & notifies online user
assert.equal(rt2.bridgeSmail("Wizard", "alice", "Mensagem do MOO via smail"), 1);
assert.match(rt2.popTx(10), /New \.smail from MOO:Wizard/);

const users = rt2.usersJson();
assert.equal(users.length, 1);
assert.equal(users[0].name, "alice");
assert.equal(users[0].room, "ua");

console.log(`NUTS WASM smoke test passed (${wasmBytes.length} byte wasm, ${persistedVfs.size} VFS files persisted)`);
