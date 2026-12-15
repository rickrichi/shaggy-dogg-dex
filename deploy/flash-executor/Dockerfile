FROM node:22-alpine
RUN apk add --no-cache util-linux
WORKDIR /app
COPY --chown=node:node worker.mjs profile.json ./
USER node
ENTRYPOINT ["node", "/app/worker.mjs", "--profile", "/app/profile.json", "--state-dir", "/state"]
