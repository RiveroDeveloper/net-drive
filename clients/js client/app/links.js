import { encode, decode, FrameReader } from './frames.mjs';

/*
 * Two ways to reach a vehicle with the same interface: ServerLink talks to the
 * real server, SimulatedLink applies the rules of server/car.c in the browser.
 * Both call onTelemetry({ speed, heading, battery, temperature }) and onLost().
 */
const REPLY_TIMEOUT = 8000;

const parseTelemetry = (data) => {
  const values = Object.fromEntries(data.split(';').map((pair) => pair.split('=')));
  const state = { speed: +values.speed, heading: +values.dir, battery: +values.battery, temperature: +values.temp };
  if (Object.values(state).some((n) => !Number.isFinite(n))) throw new Error(`Bad telemetry: ${data}`);
  return state;
};

export class LinkError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export class ServerLink {
  #socket; #timer; #health = ''; #waiting = []; #closed = false;

  static url() {
    const configured = window.__NETRIDE_CONFIG__?.WS_URL;
    return configured || `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/`;
  }

  /** Resolves with the role once the server accepts the credentials. */
  async open(username, password) {
    await new Promise((resolve, reject) => {
      try { this.#socket = new WebSocket(ServerLink.url()); } catch { reject(new LinkError('unreachable')); return; }
      const late = setTimeout(() => { this.close(); reject(new LinkError('unreachable')); }, REPLY_TIMEOUT);
      this.#socket.onopen = () => { clearTimeout(late); resolve(); };
      this.#socket.onclose = () => { clearTimeout(late); reject(new LinkError('unreachable')); };
    });
    const reader = new FrameReader();
    this.#socket.onmessage = (e) => reader.push(e.data).forEach((frame) => this.#receive(decode(frame)));
    this.#socket.onclose = () => this.#lost();

    let reply;
    try { reply = await this.#request('LOGIN', `${username};${password}`); } catch (e) { this.close(); throw e; }
    if (reply.action !== 'OK') {
      this.close();
      throw new LinkError(reply.data === 'SERVER_FULL' ? 'full' : 'credentials');
    }
    // the server drops clients that keep reporting errors
    this.#timer = setInterval(() => {
      if (this.#health) this.#socket.send(encode('STATUS', this.#health));
      this.#health = '';
    }, 2000);
    return /role=(\w+)/.exec(reply.data)?.[1] || 'OBSERVER';
  }

  async command(name) {
    const { action } = await this.#request('COMMAND', name);
    if (action === 'DENIED') throw new LinkError('denied');
    if (action !== 'OK') throw new LinkError('rejected');
  }

  async users() {
    const { action, data } = await this.#request('LIST');
    if (action !== 'OK') throw new LinkError('denied');
    return data.split(',').map((u) => u.split(':')).filter((u) => u.length >= 3 && u[1] !== 'NONE')
      .map(([name, role, address]) => ({ name, role, address }));
  }

  close() {
    this.#closed = true;
    this.#end();
    if (this.#socket) { this.#socket.onclose = null; this.#socket.close(); }
  }

  // replies come in the order of the requests
  #request(action, data) {
    return new Promise((resolve, reject) => {
      if (this.#socket?.readyState !== WebSocket.OPEN) { reject(new LinkError('unreachable')); return; }
      const entry = { resolve, reject, late: setTimeout(() => {
        // a missing reply would pair the next ones with the wrong request
        reject(new LinkError('timeout'));
        this.#socket.close();
      }, REPLY_TIMEOUT) };
      this.#waiting.push(entry);
      this.#socket.send(encode(action, data));
    });
  }

  #receive(message) {
    if (message.action === 'DATA') {
      try {
        this.onTelemetry?.(parseTelemetry(message.data));
        this.#health = 'OK';
      } catch (e) {
        console.error(e);
        this.#health = 'ERROR';
      }
      return;
    }
    const entry = this.#waiting.shift();
    if (entry) { clearTimeout(entry.late); entry.resolve(message); }
  }

  #end() {
    clearInterval(this.#timer);
    this.#waiting.splice(0).forEach((w) => { clearTimeout(w.late); w.reject(new LinkError('unreachable')); });
  }

  #lost() {
    this.#end();
    if (!this.#closed) this.onLost?.();
  }
}

export class SimulatedLink {
  #timer;
  #car = { speed: 0, heading: 0, battery: 100, temperature: 25 };

  async open() {
    queueMicrotask(() => this.#send());
    this.#timer = setInterval(() => {
      const car = this.#car;
      if (car.speed === 0) {
        car.battery = Math.min(100, car.battery + 1);
        if (car.temperature > 25) car.temperature -= 0.3;
      }
      this.#send();
    }, 10000);
    return 'ADMIN';
  }

  async command(name) {
    const car = this.#car;
    if (name === 'SPEED UP' && car.battery === 0) throw new LinkError('rejected');
    if (name === 'SPEED UP') car.speed = Math.min(120, car.speed + 10);
    if (name === 'SLOW DOWN') car.speed = Math.max(0, car.speed - 10);
    if (name === 'TURN LEFT') car.heading = (car.heading + 315) % 360;
    if (name === 'TURN RIGHT') car.heading = (car.heading + 45) % 360;
    car.battery = Math.max(0, car.battery - 1);
    if (car.battery === 0) car.speed = 0;
    if (car.speed > 0 && car.temperature < 50) car.temperature += 0.5;
    else if (car.speed === 0 && car.temperature > 20) car.temperature -= 0.3;
    this.#send();
  }

  async users() { return [{ name: 'you', role: 'ADMIN', address: 'this browser' }]; }

  close() { clearInterval(this.#timer); }

  #send() { this.onTelemetry?.({ ...this.#car, temperature: +this.#car.temperature.toFixed(1) }); }
}
