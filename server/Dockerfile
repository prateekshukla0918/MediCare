FROM node:24-trixie-slim AS base
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY server/package*.json ./
RUN npm ci
COPY server/prisma ./prisma
COPY server/src ./src
COPY server/tsconfig.json ./
RUN npm run prisma:postgres:generate && npm run build

FROM base AS migrate
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/package*.json ./
USER node
CMD ["npm", "run", "prisma:postgres:deploy"]

FROM build AS production-dependencies
# Prisma Client's optional CLI peer can survive npm prune.
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
    && rm -rf node_modules/prisma node_modules/@prisma/config node_modules/typescript node_modules/@typescript

FROM gcr.io/distroless/nodejs24-debian13:nonroot AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5001 PATH=/nodejs/bin:/usr/bin:/bin
COPY --from=production-dependencies --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=build --chown=65532:65532 /app/dist ./dist
COPY --from=build --chown=65532:65532 /app/package*.json ./
USER 65532:65532
EXPOSE 5001
ENTRYPOINT []
CMD ["node", "dist/index.js"]
