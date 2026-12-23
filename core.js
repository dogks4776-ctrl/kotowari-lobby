// ロビーの中身(部屋の作成・一覧・参加・退出・シグナル・中継)。
// Cloudflare の Durable Object と、試験用の Node サーバーの両方から同じコードを使う。
const MAX_ROOMS = 60;
const clean = (s, n) => Array.from(String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim()).slice(0, n).join('');
const KITS = ['raito', 'homura', 'hayato', 'hibiki'];

export class LobbyCore {
  constructor() {
    this.clients = new Map(); // id -> { id, send, name, kit, room }
    this.rooms = new Map(); // id -> { id, title, members: [id], state }
    this.seq = 1; this.rseq = 1;
  }
  connect(send) {
    const id = 'p' + (this.seq++).toString(36) + Math.random().toString(36).slice(2, 5);
    const c = { id, send, name: 'プレイヤー', kit: 'raito', room: null };
    this.clients.set(id, c);
    this._send(c, { t: 'welcome', id });
    this._sendRooms(c);
    return id;
  }
  disconnect(id) {
    const c = this.clients.get(id);
    if (!c) return;
    this._leave(c);
    this.clients.delete(id);
  }
  _send(c, m) { try { c.send(JSON.stringify(m)); } catch (e) { /* 切れた相手には送れない */ } }
  _info(c) { return { id: c.id, name: c.name, kit: c.kit }; }
  _roomView(r) { return { id: r.id, title: r.title, state: r.state, host: r.members[0], members: r.members.map((m) => this._info(this.clients.get(m))) }; }
  _list() {
    return [...this.rooms.values()].map((r) => {
      const h = this.clients.get(r.members[0]);
      return { id: r.id, title: r.title, n: r.members.length, max: 2, state: r.state, host: h ? h.name : '', kit: h ? h.kit : 'raito' };
    });
  }
  _sendRooms(c) { this._send(c, { t: 'rooms', list: this._list() }); }
  _broadcastRooms() { for (const c of this.clients.values()) if (!c.room) this._sendRooms(c); }
  _toRoom(r, m, except) { for (const id of r.members) { const c = this.clients.get(id); if (c && id !== except) this._send(c, m); } }
  _leave(c) {
    const r = c.room && this.rooms.get(c.room);
    c.room = null;
    if (!r) return;
    r.members = r.members.filter((m) => m !== c.id);
    if (!r.members.length) this.rooms.delete(r.id);
    else {
      r.state = 'waiting'; // 片方が抜けたら待機に戻る
      this._toRoom(r, { t: 'ev', kind: 'leave', who: this._info(c) });
      this._toRoom(r, { t: 'room', room: this._roomView(r) });
    }
    this._send(c, { t: 'left' });
    this._broadcastRooms();
  }
  handle(id, raw) {
    const c = this.clients.get(id);
    if (!c) return;
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'hello': c.name = clean(m.name, 12) || 'プレイヤー'; if (KITS.includes(m.kit)) c.kit = m.kit; break;
      case 'ping': this._send(c, { t: 'pong', n: m.n }); break;
      case 'list': this._sendRooms(c); break;
      case 'kit': {
        if (!KITS.includes(m.kit)) break;
        c.kit = m.kit;
        const r = c.room && this.rooms.get(c.room);
        if (r) this._toRoom(r, { t: 'room', room: this._roomView(r) });
        break;
      }
      case 'create': {
        if (c.room) this._leave(c);
        if (this.rooms.size >= MAX_ROOMS) { this._send(c, { t: 'err', msg: '部屋がいっぱいです' }); break; }
        const r = { id: 'r' + (this.rseq++).toString(36), title: clean(m.title, 16) || c.name + 'の部屋', members: [c.id], state: 'waiting' };
        this.rooms.set(r.id, r); c.room = r.id;
        this._send(c, { t: 'room', room: this._roomView(r) });
        this._send(c, { t: 'ev', kind: 'join', who: this._info(c), self: true });
        this._broadcastRooms();
        break;
      }
      case 'join': {
        const r = this.rooms.get(m.room);
        if (!r) { this._send(c, { t: 'err', msg: '部屋が見つかりません' }); this._sendRooms(c); break; }
        if (r.members.length >= 2 || r.state !== 'waiting') { this._send(c, { t: 'err', msg: 'この部屋は入れません' }); this._sendRooms(c); break; }
        if (c.room) this._leave(c);
        r.members.push(c.id); c.room = r.id;
        this._toRoom(r, { t: 'room', room: this._roomView(r) });
        this._toRoom(r, { t: 'ev', kind: 'join', who: this._info(c) }, c.id);
        this._send(c, { t: 'ev', kind: 'join', who: this._info(c), self: true });
        this._broadcastRooms();
        break;
      }
      case 'leave': this._leave(c); break;
      case 'start': {
        const r = c.room && this.rooms.get(c.room);
        if (!r || r.members[0] !== c.id || r.members.length < 2) break;
        r.state = 'playing';
        this._toRoom(r, { t: 'start', host: r.members[0], room: this._roomView(r) });
        this._broadcastRooms();
        break;
      }
      case 'end': { // 試合が終わったら待機に戻す
        const r = c.room && this.rooms.get(c.room);
        if (r && r.state === 'playing') { r.state = 'waiting'; this._toRoom(r, { t: 'room', room: this._roomView(r) }); this._broadcastRooms(); }
        break;
      }
      case 'sig': case 'relay': {
        const r = c.room && this.rooms.get(c.room);
        if (!r) break;
        this._toRoom(r, { t: m.t, d: m.d, from: c.id }, c.id);
        break;
      }
      default: break;
    }
  }
}
