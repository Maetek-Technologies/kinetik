FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY packages ./packages
COPY examples/rideshare-reference ./examples/rideshare-reference

RUN pnpm install --frozen-lockfile --filter @maetek/kinetik-example-rideshare...
RUN pnpm --filter @maetek/kinetik-example-rideshare... build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/examples/rideshare-reference ./examples/rideshare-reference

EXPOSE 4000
CMD ["node", "examples/rideshare-reference/dist/server.js"]
