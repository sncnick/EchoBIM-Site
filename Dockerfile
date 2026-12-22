FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production IN_CONTAINER=1 DATA_DIR=/data TILE_DIR=/tiles NATIVE_CACHE=/native PORT=4318
COPY package.json package-lock.json ./
# Pinned, platform-neutral JS and WASM. No npm registry access in the build.
COPY node_modules ./node_modules
RUN npm ls --all --offline --omit=dev && mkdir -p /data /tiles /native && chown node:node /data
COPY LICENSE THIRD_PARTY.md server.cjs ./
COPY licenses ./licenses
COPY public ./public
COPY lib ./lib
USER node
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=3s --start-period=4s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:4318/api/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","server.cjs"]
