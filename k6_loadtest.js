// import http from "k6/http";
// import { WebSocket } from "k6/experimental/websockets";
// import { check, sleep } from "k6";
// import { Counter, Rate, Trend } from "k6/metrics";

// // === CUSTOM METRICS ===
// const messagesSent      = new Counter("messages_sent");         // Total sent
// const messagesDelivered = new Rate("messages_delivered");       // Success rate
// const e2eLatency        = new Trend("e2e_latency_ms", true);    // End-to-end time

// // const GROUPS = [1, 2, 3, 4, 5];
// const GROUPS = Array.from({ length: 100 }, (_, i) => i + 1);
// const USERS = Array.from({ length: 100 }, (_, i) => ({
//   username: `user${i + 1}`,
//   password: `password${i + 1}`,
//   id: (i + 1).toString(),
// }));

// export const options = { 
//   vus: 100, 
//   duration: "5m",
//   summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)']
// };

// export default function () {
//   const user = USERS[__VU - 1];
//   let connected = false;

//   // Track messages in flight: unique content → sent timestamp
//   const pending = new Map();

//   // 1. Login
//   const login = http.post(
//     "http://localhost:8080/ChatApplication_war_exploded/api/auth/login",
//     JSON.stringify({ username: user.username, password: user.password }),
//     { headers: { "Content-Type": "application/json" } }
//   );
//   if (!check(login, { "login ok": (r) => r.status === 200 })) return;
//   const token = login.json("data.token");

//   // 2. Connect
//   const ws = new WebSocket(`ws://localhost:8081/ws?token=${token}`);

//   ws.onopen = () => {
//     connected = true;
//     console.log(`${user.username} connected`);

//     let counter = 0;
//     while (true) {
//       counter++;
//       const groupId = GROUPS[Math.floor(Math.random() * GROUPS.length)];

//       // Unique content so we can match echo
//       const content = `[LOADTEST] #${counter} from ${user.username} → group ${groupId} @ ${new Date().toISOString()}`;

//       const payload = {
//         action: "sendMessage",
//         data: {
//           messageContent: content,
//           conversationId: groupId,
//         }
//       };

//       if (ws.readyState === 1) {
//         // Record sent time
//         pending.set(content, Date.now());

//         // Count as sent with tags
//         messagesSent.add(1, { user: user.username, group: groupId });

//         ws.send(JSON.stringify(payload), { binary: false });

//         console.log(`${user.username} → group ${groupId} sent #${counter}`);
//       }

//       sleep(10);  // ← 30 seconds exactly
//     }
//   };

//   // === RECEIVE ECHO & MEASURE LATENCY ===
//   ws.onmessage = (raw) => {
//     try {
//       const msg = JSON.parse(raw);

//       if (msg.action === "newMessage" || msg.type === "newMessage") {
//         const receivedContent = 
//           msg.data?.messageContent || 
//           msg.message?.messageContent || 
//           msg.messageContent;

//         if (receivedContent && pending.has(receivedContent)) {
//           const sentAt = pending.get(receivedContent);
//           const latency = Date.now() - sentAt;

//           e2eLatency.add(latency, { user: user.username });
//           messagesDelivered.add(true, { user: user.username });
//           pending.delete(receivedContent);

//           // Optional: log delivery
//           // console.log(`${user.username} delivered in ${latency}ms`);
//         }
//       }
//     } catch (_) {}
//   };

//   ws.onerror = (e) => console.log(`WS ERROR ${user.username}:`, e);
//   ws.onclose = () => console.log(`${user.username} closed`);

//   // Wait for connection
//   const deadline = Date.now() + 10000;
//   while (!connected && Date.now() < deadline) sleep(0.1);
//   if (!connected) return;
// }



import http from "k6/http";
import { WebSocket } from "k6/experimental/websockets";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

// === METRICS ===
const messagesSent      = new Counter("messages_sent");
const messagesDelivered = new Rate("messages_delivered");
const e2eLatency        = new Trend("e2e_latency_ms", true);

const GROUPS = Array.from({ length: 100 }, (_, i) => i + 1);
const TOTAL_USERS = 300;  // Pre-generate all possible users (safe)
const USERS = Array.from({ length: TOTAL_USERS }, (_, i) => ({
  username: `user${i + 1}`,
  password: `password${i + 1}`,
  id: (i + 1).toString(),
}));

// RAMP-UP EXACTLY AS YOU ASKED
// export const options = {
//   stages: [
//     { duration: "1m", target: 200 },   // 0 → 100 users in 1st minute
//     { duration: "1m", target: 400 },   // +100 → 200 total
//     { duration: "1m", target: 600 },   // +100 → 300 total
//     { duration: "1m", target: 800 },   // +100 → 400 total
//     { duration: "1m", target: 1000 },   // +100 → 400 total
//     { duration: "1m", target: 1000 },   // +100 → 400 total
//   ],
//   summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
// };

export const options = {
  stages: [
    { duration: "1m", target: 10 },   // 0 → 100 users in 1st minute
    { duration: "1m", target: 20 },   // +100 → 200 total
  ],
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
};

// export const options = { vus:300,duration: "1m"};

export default function () {
  const vuId = __VU;  // k6 gives each VU a unique ID (1,2,3...)
  const user = USERS[vuId - 1];
  let connected = false;
  const pending = new Map();

  // 1. Login
  const login = http.post(
    "http://localhost:8080/ChatApplication_war_exploded/api/auth/login",
    JSON.stringify({ username: user.username, password: user.password }),
    { headers: { "Content-Type": "application/json" } }
  );
  if (!check(login, { "login ok": r => r.status === 200 })) return;
  const token = login.json("data.token");

  // 2. WebSocket
  const ws = new WebSocket(`ws://localhost:8081/ws?token=${token}`);

  ws.onopen = () => {
    connected = true;
    console.log(`${user.username} (VU ${vuId}) connected`);

    let counter = 0;
    while (true) {
      counter++;
      const groupId = GROUPS[Math.floor(Math.random() * GROUPS.length)];

      const content = `[LOADTEST] #${counter} from ${user.username} → group ${groupId} @ ${new Date().toISOString()}`;

      const payload = {
        action: "sendMessage",
        data: {
          messageContent: content,
          conversationId: groupId,
        }
      };

      if (ws.readyState === 1) {
        pending.set(content, Date.now());

        messagesSent.add(1, { user: user.username, group: groupId });
        ws.send(JSON.stringify(payload), { binary: false });
      }

      sleep(60);  // 10 seconds interval
    }
  };

  // === RECEIVE & MEASURE ===
  ws.onmessage = (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (msg.action === "newMessage" || msg.type === "newMessage") {
        const receivedContent = msg.data?.messageContent || msg.messageContent;
        if (receivedContent && pending.has(receivedContent)) {
          const latency = Date.now() - pending.get(receivedContent);
          e2eLatency.add(latency, { user: user.username });
          messagesDelivered.add(true, { user: user.username });
          pending.delete(receivedContent);
        }
      }
    } catch (_) {}
  };

  ws.onerror = () => {};
  ws.onclose = () => console.log(`${user.username} disconnected`);

  // Wait for connection (safe & efficient)
  const deadline = Date.now() + 10000;
  while (!connected && Date.now() < deadline) sleep(0.1);
  if (!connected) return;
}