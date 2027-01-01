const MAX_MESSAGE = 64 * 1024;
const MAX_PEERS_PER_ROOM = 40;
const cleanRoom = value => String(value || "BR-1").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "BR-1";
const safeJson = value => { try { return JSON.stringify(value); } catch { return ""; } };

const RATE_RULES = {
  pres: [18, 1000], chat: [6, 10000], npc: [8, 1000], npcreg: [2, 10000],
  mon: [20, 1000], monrm: [20, 1000], monhit: [20, 1000],
  monkill: [8, 1000], monxfer: [12, 1000], bfx: [12, 1000], wstate: [4, 1000]
};
function allowRate(attachment, type) {
  const now = Date.now();
  const rates = attachment.rates || (attachment.rates = {});
  let total = rates.__all;
  if (!total || now - total.start >= 1000) total = rates.__all = { start: now, count: 0 };
  total.count++;
  if (total.count > 100) return false;
  const rule = RATE_RULES[type];
  if (!rule) return true;
  let state = rates[type];
  if (!state || now - state.start >= rule[1]) state = rates[type] = { start: now, count: 0 };
  state.count++;
  return state.count <= rule[0];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket endpoint. Connect using a WebSocket client.", { status: 426 });
      }
      const id = env.ROOMS.idFromName("mushukorpg-rooms");
      return env.ROOMS.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class RoomHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: crypto.randomUUID(), room: "", presence: {}, joinedAt: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  peers(room) {
    return this.ctx.getWebSockets().filter(ws => {
      const a = ws.deserializeAttachment();
      return a && a.room === room;
    });
  }

  hostId(room) {
    const peers = this.peers(room).map(ws => ({ ws, a: ws.deserializeAttachment() }));
    peers.sort((x, y) => (x.a.joinedAt || 0) - (y.a.joinedAt || 0));
    return peers[0]?.a.id || null;
  }

  send(ws, data) {
    try { ws.send(JSON.stringify(data)); } catch {}
  }

  broadcast(room, data, exceptId = null, onlyIds = null) {
    for (const ws of this.peers(room)) {
      const a = ws.deserializeAttachment();
      if (!a || a.id === exceptId) continue;
      if (onlyIds && !onlyIds.includes(a.id)) continue;
      this.send(ws, data);
    }
  }

  publishPeers(room) {
    const peers = this.peers(room);
    for (const target of peers) {
      const targetId = target.deserializeAttachment()?.id;
      const list = peers.map(ws => {
        const a = ws.deserializeAttachment() || {};
        return { peer: a.id, kind: "viewer", isMe: a.id === targetId, presence: a.presence || {} };
      });
      this.send(target, { t: "peers", list });
    }
    const host = this.hostId(room);
    for (const ws of peers) this.send(ws, { t: "host", on: ws.deserializeAttachment()?.id === host });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE) {
      try { ws.close(1009, "Message too large"); } catch {}
      return;
    }
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object" || typeof m.t !== "string") return;
    let a = ws.deserializeAttachment() || { id: crypto.randomUUID(), room: "", presence: {}, joinedAt: Date.now() };

    if (m.t === "join") {
      const room = cleanRoom(m.room);
      if (a.room) return;
      if (this.peers(room).length >= MAX_PEERS_PER_ROOM) {
        this.send(ws, { t: "err", e: "sala cheia" });
        try { ws.close(1008, "Room full"); } catch {}
        return;
      }
      a.room = room;
      a.joinedAt = Date.now();
      ws.serializeAttachment(a);
      const host = this.hostId(room) === a.id;
      this.send(ws, { t: "hello", id: a.id, host });
      const savedWorld = await this.ctx.storage.get("world:global") || { chests: [], chestRespawnAt: {}, herbRespawnAt: {}, bossRespawnAt: 0, bossDead: false, dkd: false, gate: false };
      this.send(ws, { t: "worldstate", d: savedWorld });
      const savedNpcs = await this.ctx.storage.get("npcs:" + room);
      if (Array.isArray(savedNpcs) && savedNpcs.length) this.send(ws, { t: "npcinit", l: savedNpcs });
      this.publishPeers(room);
      return;
    }

    if (!a.room) return;
    const room = a.room;
    if (!allowRate(a, m.t)) {
      ws.serializeAttachment(a);
      if (m.t === "chat") this.send(ws, { t: "err", e: "mensagens demais; aguarde um instante" });
      return;
    }
    ws.serializeAttachment(a);

    if (m.t === "pres" && m.d && typeof m.d === "object") {
      const d = m.d;
      a.presence = {
        n: String(d.n || "Jogador").replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 14) || "Jogador",
        x: Number.isFinite(+d.x) ? Math.max(-100000, Math.min(100000, +d.x)) : 0,
        z: Number.isFinite(+d.z) ? Math.max(-100000, Math.min(100000, +d.z)) : 0,
        a: Number.isFinite(+d.a) ? +d.a : 0,
        mv: d.mv ? 1 : 0,
        lv: Math.max(1, Math.min(9999, Number(d.lv) || 1)),
        w: String(d.w || "").slice(0, 64),
        b: String(d.b || "").slice(0, 64),
        l: String(d.l || "").slice(0, 64),
        c: String(d.c || "").slice(0, 64),
        lk: Array.isArray(d.lk) ? d.lk.slice(0, 7).map(v => Number(v) || 0) : []
      };
      ws.serializeAttachment(a);
      this.broadcast(room, { t: "peer", peer: a.id, presence: a.presence }, a.id);
      return;
    }

    if (m.t === "emit" && m.t && typeof m.t === "string") return;

    if (m.t === "chat") {
      const d = m.d && typeof m.d === "object" ? m.d : {};
      const msg = { n: String(a.presence?.n || "Jogador").slice(0, 14), t: String(d.t || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 140) };
      if (msg.t) this.broadcast(room, { t: "chat", d: msg });
      return;
    }

    if (m.t === "wstate" && m.d && typeof m.d === "object") {
      const old = await this.ctx.storage.get("world:global") || { chests: [], chestRespawnAt: {}, bossRespawnAt: 0, bossDead: false, dkd: false, gate: false };
      const incoming = m.d;
      const chests = [...new Set([...(Array.isArray(old.chests) ? old.chests : []), ...(Array.isArray(incoming.chests) ? incoming.chests : [])]
        .filter(x => typeof x === "string" && x.length <= 40))].slice(0, 3000);
      const mergeTimers = (prior, nextValues, limit = 3000) => {
        const out = { ...(prior || {}) };
        if (nextValues && typeof nextValues === "object") {
          for (const [id, value] of Object.entries(nextValues).slice(0, limit)) {
            if (typeof id === "string" && id.length <= 48 && Number.isFinite(+value)) out[id] = Math.max(+out[id] || 0, +value);
          }
        }
        const entries = Object.entries(out);
        return entries.length > limit ? Object.fromEntries(entries.slice(-limit)) : out;
      };
      const chestRespawnAt = mergeTimers(old.chestRespawnAt, incoming.chestRespawnAt, 3000);
      const herbRespawnAt = mergeTimers(old.herbRespawnAt, incoming.herbRespawnAt, 3000);
      const next = {
        chests,
        chestRespawnAt,
        herbRespawnAt,
        bossRespawnAt: Math.max(+old.bossRespawnAt || 0, +incoming.bossRespawnAt || 0),
        bossDead: !!old.bossDead || !!incoming.bossDead,
        dkd: !!old.dkd || !!incoming.dkd,
        gate: !!old.gate || !!incoming.gate
      };
      if (safeJson(next) !== safeJson(old)) {
        await this.ctx.storage.put("world:global", next);
        this.broadcast(room, { t: "worldstate", d: next });
      }
      return;
    }

    if (m.t === "npcreg" && Array.isArray(m.l)) {
      if (this.hostId(room) !== a.id) return;
      const list = m.l.slice(0, 1500).filter(e => Array.isArray(e) && typeof e[0] === "string")
        .map(e => [e[0].slice(0, 100), Number(e[1]) || 0, Number(e[2]) || 0, 0, 0]);
      await this.ctx.storage.put("npcs:" + room, list);
      return;
    }

    if (m.t === "npc" && Array.isArray(m.l)) {
      if (this.hostId(room) !== a.id) return;
      const old = await this.ctx.storage.get("npcs:" + room) || [];
      const map = new Map(old.map(e => [e[0], e]));
      for (const e of m.l.slice(0, 1500)) {
        if (Array.isArray(e) && typeof e[0] === "string") {
          map.set(e[0].slice(0, 100), [e[0].slice(0, 100), Number(e[1]) || 0, Number(e[2]) || 0, Number(e[3]) || 0, e[4] ? 1 : 0]);
        }
      }
      const list = [...map.values()].slice(0, 1500);
      await this.ctx.storage.put("npcs:" + room, list);
      this.broadcast(room, { t: "npc", l: m.l.slice(0, 1500) }, a.id);
      return;
    }

    const relayTypes = new Set(["mon", "monrm", "monhit", "monkill", "monxfer", "bfx"]);
    if (relayTypes.has(m.t)) {
      const out = { ...m, f: a.id };
      delete out.room;
      const only = Array.isArray(m.to) ? m.to.filter(x => typeof x === "string").slice(0, MAX_PEERS_PER_ROOM) : null;
      this.broadcast(room, out, a.id, only);
    }
  }

  async webSocketClose(ws) {
    const a = ws.deserializeAttachment();
    if (a?.room) this.publishPeers(a.room);
  }

  async webSocketError(ws) {
    const a = ws.deserializeAttachment();
    if (a?.room) this.publishPeers(a.room);
  }
}
