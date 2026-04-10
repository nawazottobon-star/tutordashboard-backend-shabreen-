import process from "node:process";
import http from "node:http";
import { Server } from "socket.io";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./services/prisma.js";
import { setupMessageSocket } from "./services/messageSocketHandler.js";

const app = createApp();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*", // Adjust this in production
    methods: ["GET", "POST"],
  },
});

setupMessageSocket(io);
app.set("io", io);

async function startServer(): Promise<void> {
  const dbUrl = new URL(env.databaseUrl);
  try {
    console.log(`Connecting to database at ${dbUrl.host}...`);
    await prisma.$connect();
    console.log(`Database connection established (${dbUrl.host}/${dbUrl.pathname.replace("/", "")})`);
  } catch (error) {
    console.error("Failed to connect to the database", error);
    process.exitCode = 1;
    return;
  }

  server.listen(env.port, () => {
    console.log(`API ready on http://localhost:${env.port}`);
    console.log(`Primary frontend origin: ${env.frontendAppUrl}`);
    console.log(`OAuth redirect URI: ${env.googleRedirectUri}`);
  });

  const shutdown = async () => {
    console.log("Shutting down server...");
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void startServer();
