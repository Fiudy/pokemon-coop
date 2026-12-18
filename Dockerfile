FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY index.html style.css app.js rooms.js map.js native-profile.js server.mjs map-server.mjs checkpoint.js checkpoint-format.js checkpoint-server.mjs party.js story-server.mjs invitations.js invitations.mjs ./
EXPOSE 80
CMD ["node", "server.mjs"]



