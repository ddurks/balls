// DrawvidNet: a browser's connection to a drawvidverse world server, the
// same for every game. Opens the socket, says auth then join (with the page's
// protocol version `v`), reads the welcome (binary messages are then read and
// sent with wire.js and the schema it brings), times round trips, and
// connects again after a restart or a lost link. One file, no dependencies
// but wire.js beside it (classic <script>s, wire.js first:
// window.DrawvidNet; require or import: the module). Clients keep a copy:
// tools/scripts/copy-wire.sh <client repo>.
//
//   const conn = DrawvidNet.connect({
//     url: "wss://apple-world.drawvid.com",
//     name: "Ada",
//     join: () => ({ coatColor }),   // more join fields, asked on each connect
//     v: 3,                          // this page's protocol version, if the game checks one
//     onWelcome(welcome, again) {},  // again: after a reconnect (rejoin your room here)
//     onMessage(m) {},               // everything else, binary ones decoded
//     onStatus(status, code) {},     // see below
//     onOutdated() { location.reload(); },
//     onFull(kind, msg) {},          // each time it's turned away: "game" or "drawvidverse"
//   });
//   conn.send({ t: "i", s: 1 });     // binary if the welcome's schema has it, else JSON
//   conn.close();
//
// Status: "connecting" (the first time), "online" (welcomed), "reconnecting",
// "offline" (closed by the server, or out of tries: code says how; retry()
// starts again), "full" (turned away at join: the game holds its most players
// (WORLD_FULL, 4003), or the box has no room now (DRAWVIDVERSE_FULL, 4002)),
// "outdated" (the server speaks a newer protocol), "closed" (by close()).
//
// A full game isn't tried again (retry() does). A full drawvidverse is, every
// fullMs (with jitter), fullRetries times, staying "full" till welcomed.
//
// It connects again, backing off with jitter, `retries` times in a row, when
// the server restarts (1012), the link drops (1006…) or goes silent; not when
// it was closed on purpose (1000, 1008) or the page is out of
// date (4001, an OUTDATED err, another wire version). A hidden page waits to
// be seen again before trying.

(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const net = factory(node ? require("./wire.js") : root.DrawvidWire, root);
  if (node) module.exports = net;
  else root.DrawvidNet = net;
})(typeof self !== "undefined" ? self : this, function (DrawvidWire, root) {
  "use strict";

  // Closes worth connecting again after: going away, dropped, server error,
  // restart, try again later.
  const AGAIN = [1001, 1006, 1011, 1012, 1013];
  const OUTDATED_CLOSE = 4001;
  const FULL = { 4002: "drawvidverse", 4003: "game", DRAWVIDVERSE_FULL: "drawvidverse", WORLD_FULL: "game" };
  const now = () => performance.now();

  function connect(options) {
    const o = Object.assign(
      { token: "", retries: 8, backoffMs: 500, maxBackoffMs: 15000, pingMs: 2000, silentMs: 10000, fullMs: 30000, fullRetries: 10 },
      options
    );
    const WS = o.WebSocket || root.WebSocket;
    const doc = typeof document !== "undefined" ? document : null;
    let ws = null;
    let timer = null;
    let pinger = null;
    let pingAt = 0; // when the ping out was sent (0: none)
    let tries = 0;
    let welcomed = false; // ever: a connection after that is a reconnect
    let waiting = 0; // a try put off till the page is seen (2: while full)
    let full = null; // the full err just heard: [kind, msg]
    let fullTries = 0;
    const conn = { status: "", playerId: null, welcome: null, codec: null, rtt: undefined, heardAt: 0, send, close, retry };

    function status(s, code) {
      if (conn.status === s) return;
      conn.status = s;
      if (o.onStatus) o.onStatus(s, code);
    }
    const over = () => conn.status === "closed" || conn.status === "outdated";

    function open(stillFull) {
      clearTimeout(timer);
      waiting = 0;
      full = null;
      if (!stillFull) status(welcomed || tries ? "reconnecting" : "connecting");
      const s = (ws = new WS(o.url));
      s.binaryType = "arraybuffer";
      conn.heardAt = now();
      s.onopen = () => {
        s.send(JSON.stringify({ t: "auth", token: o.token }));
        const join = Object.assign({ t: "join", name: o.name }, typeof o.join === "function" ? o.join() : o.join);
        if (o.v !== undefined) join.v = o.v;
        s.send(JSON.stringify(join));
      };
      s.onmessage = (e) => s === ws && receive(e.data);
      s.onclose = (e) => s === ws && lost(e.code);
      s.onerror = () => {};
    }

    function receive(data) {
      conn.heardAt = now();
      let m;
      try {
        if (typeof data === "string") m = JSON.parse(data);
        else if (conn.codec) m = conn.codec.decode(new Uint8Array(data));
        else return;
      } catch (e) {
        return;
      }
      if (m.t === "welcome") {
        if (m.wire) {
          if (m.wire.v !== DrawvidWire.VERSION) return outdated();
          conn.codec = DrawvidWire.compile(m.wire.schema);
        }
        const again = welcomed;
        welcomed = true;
        tries = fullTries = 0;
        conn.welcome = m;
        conn.playerId = m.playerId;
        status("online");
        startPings();
        if (o.onWelcome) o.onWelcome(m, again);
      } else if (m.t === "pong" && pingAt) {
        conn.rtt = now() - pingAt;
        pingAt = 0;
      } else if (m.t === "err" && m.code === "OUTDATED") outdated();
      else if (m.t === "err" && FULL[m.code]) full = [FULL[m.code], m.msg];
      else if (o.onMessage) o.onMessage(m);
    }

    // A ping each pingMs (its pong times the round trip); nothing heard for
    // silentMs and the link's dead, though the browser may not have noticed.
    function startPings() {
      clearInterval(pinger);
      pingAt = 0;
      if (!o.pingMs) return;
      pinger = setInterval(() => {
        if (now() - conn.heardAt > o.silentMs) return drop(1006);
        if (pingAt) return;
        pingAt = now();
        ws.send(JSON.stringify({ t: "ping" }));
      }, o.pingMs);
    }

    // Lets the socket go (its close no longer ours).
    function drop(code) {
      clearInterval(pinger);
      const s = ws;
      ws = null;
      if (s)
        try {
          s.close();
        } catch (e) {}
      if (code) lost(code);
    }

    function lost(code) {
      clearInterval(pinger);
      ws = null;
      if (over()) return;
      if (code === OUTDATED_CLOSE) return outdated();
      if (full || FULL[code]) return turnedAway(code);
      if (AGAIN.indexOf(code) < 0 || tries >= o.retries) return status("offline", code);
      status("reconnecting");
      later(Math.min(o.maxBackoffMs, o.backoffMs * 2 ** tries++) * (0.5 + Math.random() / 2), false);
    }

    function later(delay, stillFull) {
      timer = setTimeout(() => (doc && doc.hidden ? (waiting = stillFull ? 2 : 1) : open(stillFull)), delay);
    }

    function turnedAway(code) {
      const [kind, msg] = full || [FULL[code]];
      full = null;
      status("full", code);
      if (o.onFull) o.onFull(kind, msg);
      if (kind === "drawvidverse" && fullTries < o.fullRetries) {
        fullTries++;
        later(o.fullMs * (0.75 + Math.random() / 2), true);
      }
    }

    function outdated() {
      drop();
      status("outdated");
      if (o.onOutdated) o.onOutdated();
    }

    const visible = () => waiting && !doc.hidden && open(waiting === 2);
    if (doc) doc.addEventListener("visibilitychange", visible);

    function send(m) {
      if (!ws || ws.readyState !== 1 || conn.status !== "online") return false;
      ws.send(conn.codec && conn.codec.has(m.t) ? conn.codec.encode(m) : JSON.stringify(m));
      return true;
    }

    // Try again now (say, a tap on "offline"), with all the tries.
    function retry() {
      if (over()) return;
      drop();
      tries = fullTries = 0;
      open();
    }

    function close() {
      clearTimeout(timer);
      status("closed");
      drop();
      if (doc) doc.removeEventListener("visibilitychange", visible);
    }

    open();
    return conn;
  }

  return { connect };
});
