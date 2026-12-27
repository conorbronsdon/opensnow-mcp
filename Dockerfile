# opensnow-mcp: stdio MCP server for ski snow forecasts
# Build:  docker build -t opensnow-mcp .
# Run:    docker run -i --rm -e OPENSNOW_FAVORITES="Stevens Pass; Alta" opensnow-mcp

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
COPY data ./data

# Without OPENSNOW_API_KEY, only the free public tools are listed.
USER node
CMD ["node", "dist/index.js"]
