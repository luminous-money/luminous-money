# syntax=docker/dockerfile:1
# Built from the shared `workspace` stage (node.Dockerfile), which docker-bake.hcl passes in as a
# named context.

FROM workspace AS build
RUN pnpm --filter "@luminous-money/relay..." build \
  && pnpm --filter @luminous-money/relay deploy --prod --legacy /out

FROM node:24-slim AS runtime
WORKDIR /srv
COPY --from=build /out ./
ENV NODE_ENV=production APP_ENV=production
EXPOSE 8090
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8090) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ARG VERSION=dev
ENV LUMINOUS_MONEY_VERSION=${VERSION}
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/main.js"]
