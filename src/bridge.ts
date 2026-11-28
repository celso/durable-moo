/**
 * Cross-world bridge protocol between GameWorld (LambdaMOO) and
 * NutsDurableObject (NUTS 3.3.3) over Durable Object RPC.
 */

export interface NutsBridgeEvent {
  kind: "say" | "emote" | "shout" | "moo" | "moowho" | "join" | "leave";
  room: string;
  client_id: number;
  sender: string;
  text: string;
}

export interface NutsUserPresence {
  name: string;
  room: string;
  level: string;
}

export interface NutsPresenceSnapshot {
  users: NutsUserPresence[];
}

export interface MooPresenceSnapshot {
  players: Array<{ name: string; transport: "tcp" | "ws" }>;
}

export type MooBridgeAction =
  | { type: "relay"; targetRoom: "ua"; text: string; intercept: boolean }
  | { type: "smail"; targetUser: string; text: string }
  | { type: "nutswho" }
  | { type: "none" };

/**
 * Inspect a LambdaMOO player's input line for bridge commands or ambient speech.
 *
 * Intercepted bridge commands (handled directly without mutating LambdaCore.db):
 *   @nuts <message>          -> relay to NUTS room 'ua' (Aveiro MOO Bridge)
 *   @smail <user> <message>  -> queue persistent store-and-forward NUTS .smail
 *   @nutswho                 -> list online NUTS talker users
 *
 * Ambient MOO speech (intercept: false — still executes normally in LambdaMOO):
 *   "<message>  or  say <message>  -> mirrored into NUTS 'ua' (Aveiro MOO Bridge)
 */
export function parseMooBridgeCommand(rawLine: string): MooBridgeAction {
  const line = rawLine.trim();
  if (!line) return { type: "none" };

  const lower = line.toLowerCase();

  if (lower === "@nutswho") {
    return { type: "nutswho" };
  }
  if (lower.startsWith("@nuts ")) {
    const text = line.slice(6).trim();
    if (text) return { type: "relay", targetRoom: "ua", text, intercept: true };
  }
  if (lower.startsWith("@smail ")) {
    const rest = line.slice(7).trim();
    const sp = rest.indexOf(" ");
    if (sp > 0) {
      const targetUser = rest.slice(0, sp).trim();
      const text = rest.slice(sp + 1).trim();
      if (targetUser && text) return { type: "smail", targetUser, text };
    }
  }

  // Ambient mirror of normal MOO speech into NUTS 'ua' (Aveiro MOO Bridge)
  if (line.startsWith("\"") && line.length > 1) {
    const text = line.slice(1).trim();
    if (text) return { type: "relay", targetRoom: "ua", text, intercept: false };
  }
  if (lower.startsWith("say ") && line.length > 4) {
    const text = line.slice(4).trim();
    if (text) return { type: "relay", targetRoom: "ua", text, intercept: false };
  }

  return { type: "none" };
}

/**
 * Extract a player's login name from standard LambdaMOO `connect <user> ...`
 * or `create <user> ...` lines so bridge relays show their MOO character name.
 */
export function extractMooLoginName(rawLine: string): string | null {
  const trimmed = rawLine.trim();
  const match = /^(?:co|con|conn|conne|connec|connect|cr|cre|crea|creat|create)\s+([A-Za-z0-9_-]{2,24})\b/i.exec(trimmed);
  return match ? match[1] : null;
}

/**
 * Format an inbound NUTS event for display inside LambdaMOO terminals.
 */
export function formatBridgeEventForMoo(event: NutsBridgeEvent): string | null {
  const tag = `NUTS/${event.room} ${event.sender}`;

  if (event.kind === "say" || event.kind === "moo") {
    const prefix = event.kind === "moo" ? `${tag} -> MOO` : tag;
    return `[${prefix}] ${event.text}\r\n`;
  }
  if (event.kind === "emote") {
    return `[${tag}] * ${event.sender} ${event.text}\r\n`;
  }
  if (event.kind === "shout") {
    return `[${tag} SHOUT] ${event.text}\r\n`;
  }
  if (event.kind === "join") {
    return `[NUTS/${event.room}] >>> ${event.sender} entered the Aveiro bridge.\r\n`;
  }
  if (event.kind === "leave") {
    return `[NUTS/${event.room}] <<< ${event.sender} left ${event.room}.\r\n`;
  }
  return null;
}

export function formatNutsPresenceForMoo(snapshot: NutsPresenceSnapshot): string {
  const lines = ["--- NUTS 3.3.3 Bridge: Online Users ---"];
  if (snapshot.users.length === 0) {
    lines.push("  (No NUTS users online)");
  } else {
    for (const u of snapshot.users) {
      lines.push(`  [NUTS] ${u.name} (${u.level}) in ${u.room}`);
    }
  }
  lines.push("Bridge commands: @nuts <msg>, @smail <user> <msg>, @nutswho");
  return lines.join("\r\n") + "\r\n";
}

export function formatMooPresenceForNuts(snapshot: MooPresenceSnapshot): string {
  const lines = ["~OL~FM--- LambdaMOO Players (Aveiro Bridge) ---~RS"];
  if (snapshot.players.length === 0) {
    lines.push("  (No LambdaMOO players currently connected)");
  } else {
    for (const p of snapshot.players) {
      lines.push(`  ~OL${p.name}~RS (${p.transport.toUpperCase()})`);
    }
  }
  lines.push("~FTUse .moo <message> to speak to LambdaMOO, or visit room 'ua'.~RS");
  return lines.join("\n") + "\n";
}
