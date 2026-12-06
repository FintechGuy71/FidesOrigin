FROM node:22-alpine

WORKDIR /app

RUN adduser -D -u 1001 appuser && chown -R appuser:appuser /app

# Install the exact dependency tree, including the local Prisma CLI required at build time.
COPY package*.json ./
RUN npm ci

COPY . .
RUN npx prisma generate

# Remove development-only packages after generating the client.
RUN npm prune --omit=dev && mkdir -p /app/logs && chown -R appuser:appuser /app

USER appuser

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
