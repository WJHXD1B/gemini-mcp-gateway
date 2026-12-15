FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json wrangler.jsonc ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/worker/package.json packages/worker/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/client/package.json packages/client/package.json

RUN npm ci

COPY packages/shared packages/shared
COPY packages/web packages/web
COPY packages/worker packages/worker

RUN npm run build -w @gemini-mcp/shared && npm run build -w @gemini-mcp/web

EXPOSE 8787
VOLUME ["/app/data"]

CMD ["npx", "wrangler", "dev", "--local", "--ip", "0.0.0.0", "--port", "8787", "--persist-to", "/app/data", "--show-interactive-dev-session=false", "--live-reload=false"]
