# syntax=docker/dockerfile:1
# Built from the shared `workspace` stage (node.Dockerfile), which docker-bake.hcl passes in as a
# named context.

FROM workspace AS build
RUN pnpm --filter "@luminous-money/remote..." build \
  && pnpm --filter @luminous-money/remote deploy --prod --legacy /out

FROM node:24-slim AS runtime
WORKDIR /srv
COPY --from=build /out ./
ENV NODE_ENV=production APP_ENV=production
RUN mkdir -p /data/remote && chown -R node:node /data
USER node
# Its health (its /health, on this machine's loopback: it runs with host networking).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3010) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# The release it is (docker-bake.hcl passes VERSION): the relay is told it, for /ui/sw.js.
ARG VERSION=dev
ENV LUMINOUS_MONEY_VERSION=${VERSION}
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/main.js"]
