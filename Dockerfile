FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY index.html style.css duel-pixels.js app.js compact-game.js campaign-duel-client.js campaign-duel-pause.js campaign-duel-surface.js native-interaction.mjs rooms.js room-code.js map.js native-profile.js native-ux.js server.mjs map-server.mjs checkpoint.js checkpoint-format.js checkpoint-server.mjs party.js story-server.mjs invitations.js invitations.mjs ./
COPY lab/duel-clock.mjs lab/duel-gateway.mjs lab/duel-pilot.mjs lab/duel-worker.mjs lab/emulator.mjs lab/duel-fixture.mjs lab/duel-replay.mjs lab/duel.html lab/native-invitation-gate.mjs lab/campaign-duel-repository.mjs lab/campaign-duel-snapshot.mjs lab/duel-campaign-party.mjs ./lab/
EXPOSE 80
CMD ["node", "server.mjs"]
