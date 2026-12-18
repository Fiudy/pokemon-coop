FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY index.html style.css app.js compact-game.js rooms.js map.js native-profile.js server.mjs map-server.mjs checkpoint.js checkpoint-format.js checkpoint-server.mjs party.js story-server.mjs invitations.js invitations.mjs ./
COPY lab/duel-gateway.mjs lab/duel-pilot.mjs lab/duel-worker.mjs lab/emulator.mjs lab/duel-fixture.mjs lab/duel-replay.mjs lab/duel.html ./lab/
EXPOSE 80
CMD ["node", "server.mjs"]
