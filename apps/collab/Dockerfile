# apps/collab: collaborative project course real-time service.
# Same base image and pnpm version as apps/api, so lithium needs no new base
# image. Built off-server like every GALS image. Node 24 runs the TypeScript
# sources directly (type stripping), so only dependencies are installed.
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate

FROM base AS deps
WORKDIR /app
COPY apps/collab/package.json ./
RUN echo "shamefully-hoist=true" > .npmrc && pnpm install --prod

FROM node:24-alpine AS production
WORKDIR /app
ENV NODE_ENV=production PORT=4100
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node apps/collab/package.json ./package.json
COPY --chown=node:node apps/collab/src ./src
RUN find src -name '*.test.ts' -delete
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=4 \
  CMD wget -qO- http://127.0.0.1:4100/collab/health > /dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
