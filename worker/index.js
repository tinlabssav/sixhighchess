// Cloudflare Worker entry point. Static files come from dist/ (see wrangler.jsonc); this script only sees /ws/*.
import { DurableObject } from 'cloudflare:workers';
import { parseEchoPath, echoReply } from './echo.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const room = parseEchoPath(url.pathname);
    if (room === null) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
    // The same room name always reaches the same Durable Object instance, wherever the visitors are.
    const stub = env.ECHO_ROOM.getByName(room);
    return stub.fetch(request);
  },
};

/**
 * Milestone 1 test room: echoes every message back with a server timestamp.
 * Uses the WebSocket Hibernation API (ctx.acceptWebSocket): while sockets are idle the object can be evicted
 * from memory, so an open but quiet connection costs no duration charges.
 */
export class EchoRoom extends DurableObject {
  async fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const connections = this.ctx.getWebSockets().length;
    ws.send(JSON.stringify(echoReply(message, Date.now(), connections)));
  }

  async webSocketClose(ws, code, reason) {
    // Complete the closing handshake. Newer runtimes do this automatically; then close() throws and is ignored.
    try { ws.close(code, reason); } catch {}
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch {}
  }
}
