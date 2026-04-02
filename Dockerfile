# ============================================
# Stage 1: Install dependencies
# ============================================
FROM node:20-alpine AS deps

WORKDIR /app

# Install build tools for native modules
RUN apk add --no-cache libc6-compat python3 make g++

# Copy package files
COPY package.json package-lock.json ./

# Install all dependencies (including dev)
RUN npm ci

# ============================================
# Stage 2: Build the application
# ============================================
FROM node:20-alpine AS builder

WORKDIR /app

# Copy node_modules from deps
COPY --from=deps /app/node_modules ./node_modules

# Copy source
COPY . .

# Generate Prisma client
RUN npx prisma generate

# Build TypeScript
RUN npm run build

# ============================================
# Stage 3: Production runtime
# ============================================
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

# Install runtime deps (add wget for healthcheck)
RUN apk add --no-cache libc6-compat openssl wget

# Create non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 appuser

# Copy package files
COPY package.json package-lock.json ./

# Install ONLY production deps
RUN npm ci --omit=dev && npm cache clean --force

# Copy Prisma schema (needed at runtime sometimes)
COPY prisma ./prisma

# Copy built app
COPY --from=builder /app/dist ./dist

# Copy Prisma generated client (IMPORTANT)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma

# Copy entrypoint
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# Fix permissions
RUN chown -R appuser:nodejs /app

USER appuser

EXPOSE 6720

# Healthcheck (now works because wget is installed)
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:6720/health || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]

CMD ["node", "dist/server.js"]