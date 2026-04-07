import { Server, Socket } from "socket.io";
import { verifyAccessToken } from "./sessionService.js";
import * as messageService from "./messageService.js";

export function setupMessageSocket(io: Server) {
  io.use((socket, next) => {
    const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(" ")[1];
    if (!token) {
      return next(new Error("Authentication error: Token missing"));
    }
    try {
      const payload = verifyAccessToken(token);
      socket.data.userId = payload.sub;
      socket.data.role = payload.role;
      next();
    } catch (err) {
      next(new Error("Authentication error: Invalid token"));
    }
  });

  io.on("connection", (socket: Socket) => {
    const userId = socket.data.userId;
    console.log(`User connected to messaging: ${userId}`);

    // Join a personal room for notifications/DMs
    socket.join(`user:${userId}`);

    socket.on("join_conversation", (conversationId: string) => {
      // In a real app, we should verify membership here too
      socket.join(`conv:${conversationId}`);
      console.log(`User ${userId} joined conversation ${conversationId}`);
    });

    socket.on("leave_conversation", (conversationId: string) => {
      socket.leave(`conv:${conversationId}`);
      console.log(`User ${userId} left conversation ${conversationId}`);
    });

    socket.on("send_message", async (data: { conversationId: string; content: string; type?: string; pollData?: any }) => {
      console.log(`Incoming message from ${userId} to conv ${data.conversationId}: ${data.content.substring(0, 50)}`);
      try {
        const message = await messageService.sendMessage({
          conversationId: data.conversationId,
          senderId: userId,
          content: data.content,
          type: data.type,
          pollData: data.pollData,
        });

        // Broadcast to everyone in the conversation room
        io.to(`conv:${data.conversationId}`).emit("new_message", message);
        console.log(`Message saved and broadcasted: ${message.id}`);
      } catch (error) {
        console.error("Failed to save or broadcast message:", error);
        socket.emit("error", { message: "Failed to send message" });
      }
    });

    socket.on("mark_as_read", async (data: { conversationId: string; messageId: string }) => {
      try {
        await messageService.markAsRead(data.conversationId, userId, data.messageId);
        
        // Notify others that this user has seen the message
        socket.to(`conv:${data.conversationId}`).emit("user_seen", {
          conversationId: data.conversationId,
          userId,
          messageId: data.messageId,
          seenAt: new Date(),
        });
      } catch (error) {
        console.error("Error marking as read:", error);
      }
    });

    socket.on("typing", (data: { conversationId: string; isTyping: boolean }) => {
      socket.to(`conv:${data.conversationId}`).emit("user_typing", {
        conversationId: data.conversationId,
        userId,
        isTyping: data.isTyping,
      });
    });

    socket.on("disconnect", () => {
      console.log(`User disconnected: ${userId}`);
    });
  });
}
