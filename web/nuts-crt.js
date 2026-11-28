/**
 * Cyberia (NUTS 3.3.3) :: Direct-Typing VT220 & Windows 3.11 Web Client
 *
 *   1. Stateful streaming NUTS tilde (~OL, ~FR, ~FG, ...) & ANSI CSI/SGR parser
 *   2. Same-origin WebSocket transport (/nuts/ws)
 *   3. Direct in-terminal keyboard & cursor controller
 */

// ---------------------------------------------------------------------------
// 1. NUTS 3.3.3 Tilde Color Code & Streaming ANSI CSI/SGR Parser
// ---------------------------------------------------------------------------

export const NUTS_TILDE_TO_ANSI = Object.freeze({
  RS: "\x1b[0m",
  OL: "\x1b[1m",
  UL: "\x1b[4m",
  LI: "\x1b[5m",
  RV: "\x1b[7m",
  FK: "\x1b[30m",
  FR: "\x1b[31m",
  FG: "\x1b[32m",
  FY: "\x1b[33m",
  FB: "\x1b[34m",
  FM: "\x1b[35m",
  FT: "\x1b[36m",
  FW: "\x1b[37m",
  BK: "\x1b[40m",
  BR: "\x1b[41m",
  BG: "\x1b[42m",
  BY: "\x1b[43m",
  BB: "\x1b[44m",
  BM: "\x1b[45m",
  BT: "\x1b[46m",
  BW: "\x1b[47m",
});

const FG_SGR_MAP = {
  30: "fg-black",
  31: "fg-red",
  32: "fg-green",
  33: "fg-yellow",
  34: "fg-blue",
  35: "fg-magenta",
  36: "fg-cyan",
  37: "fg-white",
};

const BG_SGR_MAP = {
  40: "bg-black",
  41: "bg-red",
  42: "bg-green",
  43: "bg-yellow",
  44: "bg-blue",
  45: "bg-magenta",
  46: "bg-cyan",
  47: "bg-white",
};

export function nutsTildeToAnsi(text) {
  return text.replace(/~([A-Z]{2})/g, (match, code) => NUTS_TILDE_TO_ANSI[code] ?? match);
}

/**
 * Stateful streaming ANSI CSI/SGR + NUTS tilde parser.
 * Handles escape sequences split across arbitrary byte chunks and preserves
 * SGR color/intensity attributes across chunk boundaries.
 */
export class AnsiStreamParser {
  constructor() {
    this.reset();
  }

  reset() {
    this.state = { bold: false, underline: false, blink: false, reverse: false, fg: "", bg: "" };
    this.pending = "";
    this.pendingCr = false;
  }

  _currentClasses() {
    const cls = [];
    if (this.state.bold) cls.push("ansi-bold");
    if (this.state.underline) cls.push("ansi-underline");
    if (this.state.blink) cls.push("ansi-blink");
    if (this.state.reverse) cls.push("ansi-reverse");
    if (this.state.fg) cls.push(this.state.fg);
    if (this.state.bg) cls.push(this.state.bg);
    return cls;
  }

  _applySgr(paramStr) {
    const params = paramStr === "" ? [0] : paramStr.split(";").map((n) => Number.parseInt(n, 10));
    for (const p of params) {
      if (Number.isNaN(p) || p === 0) {
        this.state.bold = false;
        this.state.underline = false;
        this.state.blink = false;
        this.state.reverse = false;
        this.state.fg = "";
        this.state.bg = "";
      } else if (p === 1) this.state.bold = true;
      else if (p === 22) this.state.bold = false;
      else if (p === 4) this.state.underline = true;
      else if (p === 24) this.state.underline = false;
      else if (p === 5) this.state.blink = true;
      else if (p === 25) this.state.blink = false;
      else if (p === 7) this.state.reverse = true;
      else if (p === 27) this.state.reverse = false;
      else if (FG_SGR_MAP[p]) this.state.fg = FG_SGR_MAP[p];
      else if (BG_SGR_MAP[p]) this.state.bg = BG_SGR_MAP[p];
    }
  }

  /**
   * Feed a new text chunk and return `{ clear: boolean, segments: Array<{text, classes}> }`.
   */
  push(chunk) {
    let input = chunk;
    if (this.pendingCr) {
      this.pendingCr = false;
      if (input.startsWith("\n")) input = input.slice(1);
    }
    if (input.endsWith("\r")) {
      this.pendingCr = true;
      input = input.slice(0, -1) + "\n";
    }
    input = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    const str = this.pending + input;
    this.pending = "";

    let clear = false;
    const segments = [];
    let textBuf = "";

    const flushText = () => {
      if (textBuf.length > 0) {
        segments.push({ text: textBuf, classes: this._currentClasses() });
        textBuf = "";
      }
    };

    let i = 0;
    while (i < str.length) {
      const ch = str[i];

      if (ch === "\x1b") {
        if (i + 1 >= str.length) {
          this.pending = str.slice(i);
          break;
        }
        if (str[i + 1] === "[") {
          let j = i + 2;
          while (j < str.length && ((str[j] >= "0" && str[j] <= "9") || str[j] === ";" || str[j] === "?")) {
            j++;
          }
          if (j >= str.length) {
            if (j - i <= 32) {
              this.pending = str.slice(i);
              break;
            }
            i++;
            continue;
          }
          const finalChar = str[j];
          const params = str.slice(i + 2, j);
          flushText();
          if (finalChar === "m") {
            this._applySgr(params);
          } else if (finalChar === "J" && (params === "2" || params === "3")) {
            clear = true;
            segments.length = 0;
          }
          i = j + 1;
          continue;
        }
        i += 2;
        continue;
      }

      if (ch === "~") {
        if (i + 2 >= str.length) {
          const rest = str.slice(i + 1);
          if (rest === "" || /^[A-Z]$/.test(rest)) {
            this.pending = str.slice(i);
            break;
          }
        } else {
          const code = str.slice(i + 1, i + 3);
          const ansi = NUTS_TILDE_TO_ANSI[code];
          if (ansi) {
            flushText();
            const m = /^\x1b\[([0-9;]*)m$/.exec(ansi);
            if (m) this._applySgr(m[1]);
            i += 3;
            continue;
          }
        }
      }

      textBuf += ch;
      i++;
    }

    flushText();
    return { clear, segments };
  }
}

export function parseAnsiSegments(input) {
  const parser = new AnsiStreamParser();
  const { segments } = parser.push(input);
  if (parser.pending) {
    segments.push({ text: parser.pending, classes: parser._currentClasses() });
  }
  return segments;
}

// ---------------------------------------------------------------------------
// 2. Same-Origin WebSocket Transport
// ---------------------------------------------------------------------------

export class WebSocketTransport {
  constructor(endpointPath = "/nuts/ws") {
    this.endpointPath = endpointPath;
    this.state = "disconnected";
    this.socket = null;
    this._byteListeners = new Set();
    this._controlListeners = new Set();
    this._stateListeners = new Set();
  }

  onBytes(cb) {
    this._byteListeners.add(cb);
    return () => this._byteListeners.delete(cb);
  }

  onControl(cb) {
    this._controlListeners.add(cb);
    return () => this._controlListeners.delete(cb);
  }

  onStateChange(cb) {
    this._stateListeners.add(cb);
    return () => this._stateListeners.delete(cb);
  }

  _emitBytes(bytes) {
    for (const cb of this._byteListeners) cb(bytes);
  }

  _emitControl(msg) {
    for (const cb of this._controlListeners) cb(msg);
  }

  _setState(nextState, detail = "") {
    this.state = nextState;
    for (const cb of this._stateListeners) cb(nextState, detail);
  }

  connect() {
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) return;
    this._setState("connecting", this.endpointPath);

    const url = new URL(this.endpointPath, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";

    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.socket = ws;

    ws.addEventListener("open", () => {
      if (this.socket !== ws) return;
      this._setState("connected", url.pathname);
    });

    ws.addEventListener("message", (event) => {
      if (this.socket !== ws) return;
      if (event.data instanceof ArrayBuffer) {
        this._emitBytes(new Uint8Array(event.data));
      } else if (typeof event.data === "string") {
        try {
          this._emitControl(JSON.parse(event.data));
        } catch {
          this._emitBytes(new TextEncoder().encode(event.data));
        }
      }
    });

    ws.addEventListener("error", () => {
      if (this.socket === ws) this._setState("error", "WebSocket error");
    });

    ws.addEventListener("close", (ev) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this._setState("disconnected", ev.reason || `code ${ev.code}`);
    });
  }

  disconnect() {
    if (!this.socket) return;
    try {
      this.socket.close(1000, "Client disconnect");
    } catch {
      // ignore
    }
    this.socket = null;
  }

  sendBytes(bytes) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(bytes);
    return true;
  }

  sendControl(payload) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }
}

// ---------------------------------------------------------------------------
// 3. Direct In-Terminal VT220 / Windows 3.11 Controller
// ---------------------------------------------------------------------------

function initBrowserApp() {
  const screenEl = document.getElementById("terminal");
  const viewportEl = document.getElementById("crt-viewport");
  const historyEl = document.getElementById("crt-history");
  const beforeEl = document.getElementById("crt-input-before");
  const cursorEl = document.getElementById("crt-cursor");
  const afterEl = document.getElementById("crt-input-after");
  const hiddenInput = document.getElementById("term-hidden-input");
  const connectBtn = document.getElementById("connect-btn");
  const vt220Led = document.getElementById("vt220-led");
  const footerStatus = document.getElementById("footer-status");
  const winStatusText = document.getElementById("win-status-text");
  const winMenuConn = document.getElementById("win-menu-conn");
  const winMenuClear = document.getElementById("win-menu-clear");
  const winMenuCiist = document.getElementById("win-menu-ciist");
  const winIconTrumpet = document.getElementById("win-icon-trumpet");
  const winIconCiist = document.getElementById("win-icon-ciist");
  const winIconPing = document.getElementById("win-icon-ping");
  const winIconVt100 = document.getElementById("win-icon-vt100");
  const modeButtons = document.querySelectorAll("[data-set-mode]");

  if (!screenEl || !viewportEl || !historyEl || !hiddenInput) return;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const ansiParser = new AnsiStreamParser();
  const transport = new WebSocketTransport("/nuts/ws");

  let buffer = "";
  let caret = 0;
  let maskInput = false;
  let composing = false;
  let pingSentAt = 0;
  let recentPlainTail = "";
  const cmdHistory = [];
  let historyIdx = 0;

  const resetHiddenInput = () => {
    hiddenInput.value = " ";
    hiddenInput.setSelectionRange(1, 1);
  };
  resetHiddenInput();

  function focusTerminal() {
    if (window.getSelection()?.isCollapsed !== false) {
      hiddenInput.focus({ preventScroll: true });
    }
  }

  function renderInputLine() {
    const shown = maskInput ? "*".repeat(buffer.length) : buffer;
    const clamped = Math.max(0, Math.min(caret, shown.length));
    beforeEl.textContent = shown.slice(0, clamped);
    if (clamped < shown.length) {
      cursorEl.textContent = shown[clamped];
      afterEl.textContent = shown.slice(clamped + 1);
    } else {
      cursorEl.textContent = "\u00a0";
      afterEl.textContent = "";
    }
    viewportEl.scrollTop = viewportEl.scrollHeight;
  }

  function appendOutput(rawText) {
    const { clear, segments } = ansiParser.push(rawText);
    if (clear) {
      historyEl.textContent = "";
      recentPlainTail = "";
    }
    const frag = document.createDocumentFragment();
    let plainAdded = "";
    for (const seg of segments) {
      plainAdded += seg.text;
      if (seg.classes.length === 0) {
        frag.appendChild(document.createTextNode(seg.text));
      } else {
        const span = document.createElement("span");
        span.className = seg.classes.join(" ");
        span.textContent = seg.text;
        frag.appendChild(span);
      }
    }
    historyEl.appendChild(frag);
    viewportEl.scrollTop = viewportEl.scrollHeight;

    if (plainAdded.length > 0) {
      recentPlainTail = (recentPlainTail + plainAdded).slice(-80);
      const lower = recentPlainTail.toLowerCase();
      if (lower.includes("password:")) {
        maskInput = true;
      } else if (plainAdded.trim().length > 0) {
        maskInput = false;
      }
    }
    renderInputLine();
  }

  function submitLine() {
    if (transport.state !== "connected") return;
    const line = buffer;
    const echoed = maskInput ? "*".repeat(line.length) : line;
    buffer = "";
    caret = 0;
    appendOutput(`${echoed}\n`);
    if (!maskInput && line.trim()) {
      cmdHistory.push(line);
      if (cmdHistory.length > 100) cmdHistory.shift();
      historyIdx = cmdHistory.length;
    }
    maskInput = false;
    transport.sendBytes(encoder.encode(line + "\n"));
    renderInputLine();
  }

  function insertText(text) {
    if (transport.state !== "connected") return;
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const piece = lines[i];
      if (piece) {
        buffer = buffer.slice(0, caret) + piece + buffer.slice(caret);
        caret += piece.length;
      }
      if (i < lines.length - 1) submitLine();
    }
    renderInputLine();
  }

  function setMode(mode) {
    const next = mode === "win31" ? "win31" : "ciist";
    document.body.dataset.mode = next;
    for (const btn of modeButtons) {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-set-mode") === next));
    }
    focusTerminal();
  }

  screenEl.addEventListener("pointerup", focusTerminal);
  screenEl.addEventListener("focus", focusTerminal);

  hiddenInput.addEventListener("keydown", (ev) => {
    if (ev.isComposing || composing) return;
    const ctrl = ev.ctrlKey && !ev.altKey && !ev.metaKey;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c" && !window.getSelection()?.isCollapsed) {
      return;
    }

    let handled = true;
    if (ev.key === "Enter") {
      submitLine();
    } else if (ev.key === "Backspace") {
      if (caret > 0) {
        buffer = buffer.slice(0, caret - 1) + buffer.slice(caret);
        caret--;
      }
    } else if (ev.key === "Delete") {
      if (caret < buffer.length) {
        buffer = buffer.slice(0, caret) + buffer.slice(caret + 1);
      }
    } else if (ev.key === "ArrowLeft") {
      caret = Math.max(0, caret - 1);
    } else if (ev.key === "ArrowRight") {
      caret = Math.min(buffer.length, caret + 1);
    } else if (ev.key === "Home" || (ctrl && ev.key.toLowerCase() === "a")) {
      caret = 0;
    } else if (ev.key === "End" || (ctrl && ev.key.toLowerCase() === "e")) {
      caret = buffer.length;
    } else if (ctrl && ev.key.toLowerCase() === "u") {
      buffer = buffer.slice(caret);
      caret = 0;
    } else if (ctrl && ev.key.toLowerCase() === "k") {
      buffer = buffer.slice(0, caret);
    } else if (ctrl && ev.key.toLowerCase() === "w") {
      const before = buffer.slice(0, caret).replace(/\s+$/, "");
      const cut = before.lastIndexOf(" ") + 1;
      buffer = buffer.slice(0, cut) + buffer.slice(caret);
      caret = cut;
    } else if (ctrl && ev.key.toLowerCase() === "c") {
      buffer = "";
      caret = 0;
      appendOutput("^C\n");
    } else if (ctrl && ev.key.toLowerCase() === "l") {
      historyEl.textContent = "";
    } else if (ev.key === "ArrowUp") {
      if (cmdHistory.length > 0 && historyIdx > 0) {
        historyIdx--;
        buffer = cmdHistory[historyIdx];
        caret = buffer.length;
      }
    } else if (ev.key === "ArrowDown") {
      if (historyIdx < cmdHistory.length - 1) {
        historyIdx++;
        buffer = cmdHistory[historyIdx];
      } else {
        historyIdx = cmdHistory.length;
        buffer = "";
      }
      caret = buffer.length;
    } else {
      handled = false;
    }

    if (handled) {
      ev.preventDefault();
      resetHiddenInput();
      renderInputLine();
    }
  });

  hiddenInput.addEventListener("paste", (ev) => {
    ev.preventDefault();
    insertText(ev.clipboardData?.getData("text/plain") ?? "");
    resetHiddenInput();
  });

  const consumeHidden = () => {
    const text = hiddenInput.value.startsWith(" ") ? hiddenInput.value.slice(1) : hiddenInput.value;
    if (text) insertText(text);
    resetHiddenInput();
  };

  hiddenInput.addEventListener("compositionstart", () => { composing = true; });
  hiddenInput.addEventListener("compositionend", () => { composing = false; consumeHidden(); });
  hiddenInput.addEventListener("input", (ev) => {
    if (composing || ev.isComposing) return;
    if (ev.inputType === "deleteContentBackward") {
      if (caret > 0) {
        buffer = buffer.slice(0, caret - 1) + buffer.slice(caret);
        caret--;
      }
      resetHiddenInput();
      renderInputLine();
    } else {
      consumeHidden();
    }
  });

  transport.onBytes((bytes) => {
    appendOutput(decoder.decode(bytes, { stream: true }));
  });

  transport.onControl((msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "pong" && pingSentAt > 0) {
      const rtt = Math.max(1, Math.round(performance.now() - pingSentAt));
      pingSentAt = 0;
      if (winStatusText) winStatusText.textContent = `PING reply: ${rtt}ms`;
      appendOutput(`~FT[Trumpet PING] Reply from /nuts/ws: time=${rtt}ms~RS\n`);
    }
  });

  transport.onStateChange((state) => {
    const isConnected = state === "connected";
    if (vt220Led) vt220Led.dataset.state = state;
    if (footerStatus) {
      footerStatus.textContent = isConnected
        ? "Connected to /nuts/ws"
        : state === "connecting"
          ? "Connecting…"
          : "Disconnected";
    }
    if (winStatusText) {
      winStatusText.textContent = isConnected ? "TCP Connected" : state === "connecting" ? "Connecting…" : "Offline";
    }
    if (connectBtn) {
      connectBtn.textContent = isConnected ? "Disconnect" : state === "connecting" ? "Connecting…" : "Connect";
      connectBtn.disabled = state === "connecting";
    }
    if (winMenuConn) {
      winMenuConn.innerHTML = isConnected ? "<u>D</u>isconnect" : "<u>C</u>onnect";
    }

    if (isConnected) {
      ansiParser.reset();
      recentPlainTail = "";
      focusTerminal();
    } else if (state === "disconnected") {
      buffer = "";
      caret = 0;
      appendOutput("\n[Disconnected. Click Connect to reconnect.]\n");
    }
  });

  function toggleConnection() {
    if (transport.state === "connected") transport.disconnect();
    else transport.connect();
  }

  connectBtn?.addEventListener("click", toggleConnection);
  winMenuConn?.addEventListener("click", toggleConnection);
  winIconTrumpet?.addEventListener("click", () => {
    if (transport.state !== "connected") transport.connect();
    focusTerminal();
  });

  for (const btn of modeButtons) {
    btn.addEventListener("click", () => setMode(btn.getAttribute("data-set-mode")));
  }
  winIconCiist?.addEventListener("click", () => setMode("ciist"));
  winMenuCiist?.addEventListener("click", () => setMode("ciist"));
  winIconVt100?.addEventListener("click", focusTerminal);

  winMenuClear?.addEventListener("click", () => {
    historyEl.textContent = "";
    focusTerminal();
  });

  winIconPing?.addEventListener("click", () => {
    if (transport.state !== "connected") {
      if (winStatusText) winStatusText.textContent = "Connect first";
      return;
    }
    pingSentAt = performance.now();
    transport.sendControl({ type: "ping" });
  });

  window.addEventListener("pagehide", () => transport.disconnect());

  renderInputLine();
  transport.connect();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initBrowserApp);
  } else {
    initBrowserApp();
  }
}
