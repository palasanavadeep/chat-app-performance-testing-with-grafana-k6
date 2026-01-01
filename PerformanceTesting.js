import http from 'k6/http';
import { WebSocket } from 'k6/experimental/websockets';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// === CUSTOM METRICS ===
const messagesSent = new Counter('messages_sent_total');
const messagesDelivered = new Rate('messages_delivered_rate');
const e2eLatency = new Trend('e2e_latency_ms', true);
const successfulLogins = new Rate('successful_logins');
const successfulConnections = new Rate('successful_ws_connections');

// === CONFIG ===
const REST_SERVER = 'http://localhost:8080/ChatApplication_war_exploded';
const WS_SERVER = 'ws://localhost:8081/ws';

const TOTAL_GROUPS = 50;
const MESSAGE_INTERVAL_SEC = 30;  // As you requested
const TEST_DURATION = '15m';      // Total test time

// Pre-generate 1000 realistic users (safe for 800+ VUs)
const USERS = Array.from({ length: 1000 }, (_, i) => ({
  username: `user${i + 1}`,
  password: `password${i + 1}`,
}));

export const options = {
  stages: [
    { duration: '2m', target: 200 },
    { duration: '2m', target: 400 },
    { duration: '2m', target: 600 },
    { duration: '2m', target: 800 },
    { duration: '5m', target: 800 },  // Hold 800 users
    { duration: '3m', target: 0 },    // Ramp down
  ],
  discardResponseBodies: true,
};

export default function () {
  const vuId = __VU;
  const userIndex = (vuId - 1) % USERS.length;
  const user = USERS[userIndex];

    // === 1. LOGIN - 100% SAFE VERSION ===
  // Login
    const login = http.post(
      `${REST_SERVER}/api/auth/login`,
      JSON.stringify({ username: user.username, password: user.password }),
      { headers: { "Content-Type": "application/json" } }
    );
    if (!check(login, { "login ok": r => r.status === 200 })){
        successfulLogins.add(false);
        return;
    }
    const token = login.json("data.token");
  

  successfulLogins.add(true);
  console.log(`Login SUCCESS for ${user.username}`);

  // === 2. WebSocket Connection ===
  const ws = new WebSocket(`${WS_SERVER}?token=${token}`);

  let connected = false;
  let messageCounter = 0;
  const pendingMessages = new Map();  // content → sent timestamp

  ws.onopen = () => {
    connected = true;
    successfulConnections.add(true);

    // Send message every 30 seconds
    const interval = setInterval(() => {
      messageCounter++;
      const groupId = Math.floor(Math.random() * TOTAL_GROUPS) + 1;
      const content = `[LOADTEST] VU${vuId} #${messageCounter} → group ${groupId} @ ${new Date().toISOString()}`;

      const payload = {
        action: 'sendMessage',
        data: {
          messageContent: content,
          conversationId: groupId,
        },
      };

      if (ws.readyState === WebSocket.OPEN) {
        pendingMessages.set(content, Date.now());
        ws.send(JSON.stringify(payload));
        messagesSent.add(1, { user: user.username, group: groupId });
      }
    }, MESSAGE_INTERVAL_SEC * 1000);

    // Cleanup on close
    ws.onclose = () => clearInterval(interval);
  };

  ws.onmessage = (raw) => {
    try {
      const msg = JSON.parse(raw);
      const action = msg.action || msg.type;
      if (action === 'newMessage') {
        const receivedContent = msg.data?.body || msg.data?.messageContent || msg.messageContent;
        if (receivedContent && pendingMessages.has(receivedContent)) {
          const latency = Date.now() - pendingMessages.get(receivedContent);
          e2eLatency.add(latency);
          messagesDelivered.add(true);
          pendingMessages.delete(receivedContent);
        }
      }
    } catch (e) {
      // ignore parse errors
    }
  };

  ws.onerror = () => successfulConnections.add(false);
  ws.onclose = () => { /* cleanup handled above */ };

  // Wait max 10s for connection
  const deadline = Date.now() + 10000;
  while (!connected && Date.now() < deadline) sleep(0.1);

  if (!connected) return;

  // Keep VU alive for full test duration
  sleep(TEST_DURATION.replace('m', '') * 60);

  ws.close();
}