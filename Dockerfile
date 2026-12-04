# syntax=docker/dockerfile:1.7
# LensRepo - single image: Express API + server-rendered frontend behind one port.

# ---- 1. Build the frontend as a plain Node server (the default build targets Cloudflare Workers) ----
FROM node:26-alpine AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund
COPY . .
# Empty = the browser calls /api on the same origin, which is what this image serves.
ARG VITE_API_BASE_URL=""
ENV NITRO_PRESET=node-server \
    VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npm run build

# ---- 2. Production dependencies for the API only ----
FROM node:26-alpine AS api-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- 3. Runtime image ----
FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
    PORT=5000
WORKDIR /app
RUN addgroup -S lensrepo && adduser -S lensrepo -G lensrepo
COPY --from=api-deps /app/server/node_modules ./server/node_modules
COPY server ./server
COPY --from=web-build /app/.output ./.output
USER lensrepo
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# start.js launches the frontend on an internal port, then the API on $PORT, and proxies non-/api traffic.
CMD ["node", "server/start.js"]
