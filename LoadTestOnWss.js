import http from "k6/http";
import ws from "k6/ws";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

// === METRICS ===
const messagesSent      = new Counter("messages_sent");
const messagesDelivered = new Rate("messages_delivered");
const e2eLatency        = new Trend("e2e_latency_ms", true);

// CONFIG
const REST_SERVER = "http://localhost:8080/ChatApplication_war_exploded";
const WSS         = "ws://localhost:8081";

const GROUPS = Array.from({ length: 50 }, (_, i) => i + 1);
const TOTAL_USERS = 1500;
const USERS = Array.from({ length: TOTAL_USERS }, (_, i) => ({
  username: `user${i + 1}`,
  password: `password${i + 1}`,
  id: (i + 1).toString(),
}));

export const options = {
  stages: [
    { duration: "1m", target: 200 },
    { duration: "1m", target: 400 },
    { duration: "1m", target: 600 },
    { duration: "1m", target: 800 },
    { duration: "1m", target: 1000 },
    // { duration: "1m", target: 500 },
  ],
};

// ---- MAIN TEST ----
export default function () {
  const vuId = __VU;
  const user = USERS[vuId - 1];
  const pending = new Map();

  // 1) Login
  const login = http.post(
    `${REST_SERVER}/api/auth/login`,
    JSON.stringify({ username: user.username, password: user.password }),
    { headers: { "Content-Type": "application/json" } }
  );

  if (!check(login, { "login success": (r) => r.status === 200 })) {
    console.error(`Login failed for ${user.username}`);
    return;
  }

  const token = login.json("data.token");

  // 2) WebSocket Connection
  ws.connect(`${WSS}/ws?token=${token}`, {}, (socket) => {
    console.log(`${user.username} connected (VU ${vuId})`);

    socket.on("open", () => {
      let counter = 0;

      // ===== SEND MESSAGE EVERY 10 SECONDS (NO INFINITE LOOP) =====
      const intervalId = socket.setInterval(() => {
        counter++;

        const groupId = GROUPS[Math.floor(Math.random() * GROUPS.length)];
        const content = `[LOADTEST] #${counter} from ${user.username} → group ${groupId} @ ${new Date().toISOString()}`;

        const payload = {
          action: "sendMessage",
          data: {
            messageContent: content,
            conversationId: groupId,
          },
        };

        pending.set(content, Date.now());
        messagesSent.add(1);

        socket.send(JSON.stringify(payload));
      }, 10000); // send every 10 seconds

      // ===== RECEIVE MESSAGES =====
      socket.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw);

          if (msg.action === "newMessage") {
            const receivedContent = msg.data?.body;

            if (pending.has(receivedContent)) {
              const latency = Date.now() - pending.get(receivedContent);
              e2eLatency.add(latency);
              messagesDelivered.add(true);
              pending.delete(receivedContent);
            }
          }
        } catch (_) {}
      });

      socket.on("error", (e) => {
        console.error(`${user.username} socket error: ${e.error()}`);
      });

      socket.on("close", () => {
        socket.clearInterval(intervalId);
        console.log(`${user.username} disconnected`);
      });
    });

    socket.setTimeout(() => {
      console.log(`${user.username} timeout → closing socket`);
      socket.close();
    }, 60 * 60 * 1000); // 1-hour safety timeout
  });

  // k6 requires each VU to exit the iteration
  sleep(1);
}
