import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractMooLoginName,
  formatBridgeEventForMoo,
  formatMooPresenceForNuts,
  formatNutsPresenceForMoo,
  parseMooBridgeCommand,
} from "../src/bridge";

test("parseMooBridgeCommand parses explicit bridge commands and ambient MOO speech", () => {
  assert.deepEqual(parseMooBridgeCommand("@nutswho"), { type: "nutswho" });
  assert.deepEqual(parseMooBridgeCommand("@nuts Ola Aveiro!"), {
    type: "relay",
    targetRoom: "ua",
    text: "Ola Aveiro!",
    intercept: true,
  });
  assert.deepEqual(parseMooBridgeCommand("@smail celso Mensagem de teste"), {
    type: "smail",
    targetUser: "celso",
    text: "Mensagem de teste",
  });
  assert.deepEqual(parseMooBridgeCommand("\"Hello room"), {
    type: "relay",
    targetRoom: "ua",
    text: "Hello room",
    intercept: false,
  });
  assert.deepEqual(parseMooBridgeCommand("say Bom dia"), {
    type: "relay",
    targetRoom: "ua",
    text: "Bom dia",
    intercept: false,
  });
  assert.deepEqual(parseMooBridgeCommand("look"), { type: "none" });
});

test("extractMooLoginName captures connect/create player names", () => {
  assert.equal(extractMooLoginName("connect wizard"), "wizard");
  assert.equal(extractMooLoginName("co celso secret123"), "celso");
  assert.equal(extractMooLoginName("create Guest1 pass"), "Guest1");
  assert.equal(extractMooLoginName("say connect wizard"), null);
});

test("bridge formatters render NUTS events and cross-world presence", () => {
  const sayLine = formatBridgeEventForMoo({
    kind: "say",
    room: "ua",
    client_id: 2,
    sender: "celso",
    text: "Ola LambdaMOO!",
  });
  assert.equal(sayLine, "[NUTS/ua celso] Ola LambdaMOO!\r\n");

  const mooLine = formatBridgeEventForMoo({
    kind: "moo",
    room: "rccn",
    client_id: 2,
    sender: "celso",
    text: "Hello from RCCN",
  });
  assert.equal(mooLine, "[NUTS/rccn celso -> MOO] Hello from RCCN\r\n");

  const nutsPresence = formatNutsPresenceForMoo({
    users: [{ name: "celso", room: "ua", level: "USER" }],
  });
  assert.match(nutsPresence, /\[NUTS\] celso \(USER\) in ua/);

  const mooPresence = formatMooPresenceForNuts({
    players: [{ name: "wizard", transport: "ws" }],
  });
  assert.match(mooPresence, /LambdaMOO Players/);
  assert.match(mooPresence, /wizard.*\(WS\)/);
});
