# opensnow-mcp: stdio MCP server for the OpenSnow partner API
# Build:  docker build -t opensnow-mcp .
# Run:    docker run -i --rm -e OPENSNOW_API_KEY opensnow-mcp

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=builder /app/dist ./dist

# The server starts and lists its tools without OPENSNOW_API_KEY; calls then
# return an error that says how to get a key.
USER node
CMD ["node", "dist/index.js"]
