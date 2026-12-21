import { createServer } from "node:http";
import { isRoomCode, roomCodeSegment } from "./room-code.js";
import { createStoryStore } from "./story-server.mjs";
import { attachMapSocket } from "./map-server.mjs";
import { checkpointRoute } from "./checkpoint-server.mjs";
import { nativeRom, isNativeRom } from "./native-profile.js";
import { attachDuelPilot } from "./lab/duel-gateway.mjs";
import { createRoomSaveSnapshotRepository } from "./lab/campaign-duel-repository.mjs";
import { campaignDuelSaveKey, prepareCampaignDuelSnapshot } from "./lab/campaign-duel-snapshot.mjs";
import { readCampaignPartySnapshot } from "./lab/duel-campaign-party.mjs";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.env.ROOM_DATA || "/data";
await mkdir(root, { recursive: true });
const configuredRoom = process.env.POKECOOP_DEFAULT_ROOM;
const defaultRoom = isRoomCode(configuredRoom) ? configuredRoom : null;
const roomRoute = new RegExp(`^/api/rooms/(${roomCodeSegment})/(join|presence|save|checkpoint)(?:/([a-f0-9]{64}))?$`);
if (defaultRoom) await mkdir(join(root, defaultRoom), { recursive: true });
else if (configuredRoom) console.warn("POKECOOP_DEFAULT_ROOM inválida; usando a tela de salas.");
const assets = new Map(
  await Promise.all(
    [
      ["/", "index.html", "text/html"],
      ["/style.css", "style.css", "text/css"],
      ["/app.js", "app.js", "text/javascript"],
      ["/room-code.js", "room-code.js", "text/javascript"],
      ["/compact-game.js", "compact-game.js", "text/javascript"],
      ["/campaign-duel-client.js", "campaign-duel-client.js", "text/javascript"],
      ["/duel-pixels.js", "duel-pixels.js", "text/javascript"],
      ["/campaign-duel-pause.js", "campaign-duel-pause.js", "text/javascript"],
      ["/campaign-duel-surface.js", "campaign-duel-surface.js", "text/javascript"],
      ["/native-profile.js", "native-profile.js", "text/javascript"],
  ["/native-ux.js", "native-ux.js", "text/javascript"],
      ["/map.js", "map.js", "text/javascript"],
      ["/invitations.js", "invitations.js", "text/javascript"],
      ["/rooms.js", "rooms.js", "text/javascript"],
      ["/checkpoint.js", "checkpoint.js", "text/javascript"],
      ["/checkpoint-format.js", "checkpoint-format.js", "text/javascript"],
      ["/party.js", "party.js", "text/javascript"],
      ...["sha2.js", "_md.js", "_u64.js", "utils.js"].map((file) => [
        "/vendor/" + file,
        "node_modules/@noble/hashes/" + file,
        "text/javascript",
      ]),
    ].map(async ([url, file, type]) => [
      url,
      { data: await readFile(file), type },
    ]),
  ),
);
const presence = new Map();
const writes = new Set();
const token = () => randomBytes(24).toString("hex");
const hash = (value) => createHash("sha256").update(value).digest("hex");

function reply(res, code, data) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw Object.assign(new Error("Arquivo grande demais."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readOptional(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

const romFile = process.env.ROOM_ROM_FILE || "/roms/pokefirered-speedchoice-coop.gba";
const rom = await readOptional(romFile);
const duelAssets = process.env.POKECOOP_DUEL_ASSETS;
const defaultRomHash = rom ? hash(rom) : null;
const defaultRom = isNativeRom(defaultRomHash) ? rom : null;
const duelRomFile = process.env.POKECOOP_DUEL_ROM_FILE || (defaultRomHash === nativeRom ? romFile : null);
const arenaRom = duelAssets && duelRomFile ? (duelRomFile === romFile ? rom : await readOptional(duelRomFile)) : null;
const duelPage = arenaRom && hash(arenaRom) === nativeRom
  ? await readFile(new URL("./lab/duel.html", import.meta.url)) : null;
if (duelAssets && !duelPage) console.error("Arena: ROM legada homologada indisponível.");
if (rom && !defaultRom) console.error("ROM da sala: SHA-256 incompatível.");

setInterval(() => {
  const cutoff = Date.now() - 15000;
  for (const [key, player] of presence)
    if (player.seen < cutoff) presence.delete(key);
}, 5000).unref();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (defaultRoom && req.method === "GET" && url.pathname === "/" &&
        url.searchParams.get("lobby") !== "1" && !isRoomCode(url.searchParams.get("sala")?.toLowerCase())) {
      const params = new URLSearchParams({ sala: defaultRoom });
      if (url.searchParams.get("rom") === "manual") params.set("rom", "manual");
      if (url.searchParams.get("inicio") === "manual") params.set("inicio", "manual");
      if (url.searchParams.get("janela") === "compacta") params.set("janela", "compacta");
      res.writeHead(302, { Location: "/?" + params.toString(), "Cache-Control": "no-store" });
      return res.end();
    }
    if (url.pathname === "/duel" && req.method === "GET" && duelPage) {
      res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer"});
      res.end(duelPage);
      return;
    }
    if (url.pathname === "/api/rom/default" && req.method === "GET") {
      const code = url.searchParams.get("room")?.toLowerCase();
      const secret = /^Bearer ([a-f0-9]{48})$/.exec(
        req.headers.authorization || "",
      )?.[1];
      if (
        !isRoomCode(code) ||
        !secret ||
        !(await readOptional(join(root, code, hash(secret) + ".json")))
      ) {
        return reply(res, 401, { error: "Entre na sala para baixar a ROM." });
      }
      if (!defaultRom)
        return reply(res, 503, {
          error: "ROM coop indisponível. Selecione a ROM manualmente.",
        });
      const etag = '"' + defaultRomHash + '"';
      const headers = {
        ETag: etag,
        "Cache-Control": "private, no-cache",
        Vary: "Authorization",
      };
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      res.writeHead(200, {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": defaultRom.length,
      });
      return res.end(defaultRom);
    }
    const asset = assets.get(url.pathname);
    if (req.method === "GET" && asset) {
      if (url.pathname === "/") {
        const auto = defaultRoom && url.searchParams.get("sala")?.toLowerCase() === defaultRoom &&
          url.searchParams.get("lobby") !== "1" && url.searchParams.get("inicio") !== "manual" &&
          url.searchParams.get("rom") !== "manual";
        res.writeHead(200, {"Content-Type":asset.type+"; charset=utf-8","Cache-Control":"no-store"});
        return res.end(auto ? asset.data.toString("utf8").replace('data-auto-rom="no"','data-auto-rom="yes"') : asset.data);
      }
      res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" });
      return res.end(asset.data);
    }

    const route = roomRoute.exec(url.pathname);
    if (url.pathname === "/api/rooms" && req.method === "POST") {
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomBytes(4).toString("hex");
        try { await mkdir(join(root, code)); }
        catch (error) {
          if (error.code === "EEXIST") continue;
          throw error;
        }
        return reply(res, 201, { code });
      }
      return reply(res, 503, { error: "Não foi possível criar a sala. Tente novamente." });
    }
    if (!route) return reply(res, 404, { error: "Página indisponível." });
    const [, code, action, rom] = route;
    const folder = join(root, code);
    if (action === "join" && req.method === "POST") {
      let data;
      try {
        data = JSON.parse(await body(req, 1024));
      } catch (error) {
        if (error.status) throw error;
        return reply(res, 400, { error: "Nome inválido." });
      }
      const name =
        typeof data?.name === "string" ? data.name.trim().slice(0, 24) : "";
      if (!name) return reply(res, 400, { error: "Informe seu nome." });
      const secret = token();
      const id = hash(secret);
      try {
        await writeFile(join(folder, id + ".json"), JSON.stringify({ name }), {
          flag: "wx",
        });
      } catch (error) {
        if (error.code === "ENOENT")
          return reply(res, 404, { error: "Sala não encontrada." });
        throw error;
      }
      return reply(res, 201, { secret });
    }

    const secret = /^Bearer ([a-f0-9]{48})$/.exec(
      req.headers.authorization || "",
    )?.[1];
    const id = secret && hash(secret);
    const profile = id && (await readOptional(join(folder, id + ".json")));
    if (!profile) return reply(res, 401, { error: "Entre na sala novamente." });
    if (action === "checkpoint" && isNativeRom(rom)) {
      return await checkpointRoute({ req, res, folder, id, rom, body, hash, readOptional, reply, writes });
    }
    if (action === "presence" && req.method === "POST") {
      presence.set(code + id, {
        code,
        id,
        name: JSON.parse(profile).name,
        seen: Date.now(),
      });
      return reply(res, 200, {
        players: Array.from(presence.values())
          .filter((p) => p.code === code && Date.now() - p.seen < 15000)
          .map((p) => p.name),
      });
    }

    if (action === "save" && rom) {
      const path = join(folder, id + "-" + rom + ".sav");
      if (req.method === "GET") {
        const save = await readOptional(path);
        if (!save) return reply(res, 404, { error: "Sem save na sala." });
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          ETag: '"' + hash(save) + '"',
          "Cache-Control": "no-store",
        });
        return res.end(save);
      }
      if (req.method === "PUT") {
        const save = await body(req, 512 * 1024);
        if (!save.length) return reply(res, 400, { error: "Save vazio." });
        if (writes.has(path))
          return reply(res, 409, { error: "O save está sendo atualizado." });
        writes.add(path);
        try {
          const current = await readOptional(path);
          const revision = current ? '"' + hash(current) + '"' : "none";
          if (req.headers["if-match"] !== revision)
            return reply(res, 409, { error: "O save mudou em outra sessão." });
          await writeFile(path + ".tmp", save);
          await rename(path + ".tmp", path);
          return reply(res, 200, { revision: '"' + hash(save) + '"' });
        } finally {
          writes.delete(path);
        }
      }
    }
    return reply(res, 405, { error: "Operação indisponível." });
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.headersSent)
      reply(res, error.status || 500, {
        error: error.status ? error.message : "Erro no servidor.",
      });
  }
});
async function authenticateRoom(code, secret) {
  if (!isRoomCode(code) || !/^[a-f0-9]{48}$/.test(secret)) return null;
  const id = hash(secret);
  const profile = await readOptional(join(root, code, id + ".json"));
  return profile && { id, name: JSON.parse(profile).name };
}

const campaignEnabled = process.env.POKECOOP_CAMPAIGN_DUEL === "1";
const duelPilot = duelPage ? attachDuelPilot(server, {
  assets:duelAssets,rom:duelRomFile,authenticateCampaign:campaignEnabled ? authenticateRoom : undefined,
}) : null;
const repository = createRoomSaveSnapshotRepository({root,writes,readOptional});
async function verifyCampaignPair(room, players) {
  const keys = players.map(player => campaignDuelSaveKey(room, player.id));
  const store = await repository.capture(keys);
  return store.read(keys).map((row, seat) => {
    if (!row || row.revision !== players[seat].revision) return 'save_changed';
    try {
      readCampaignPartySnapshot(row.bytes);
      return 'verified';
    } catch {
      return 'invalid_team';
    }
  });
}
async function prepareCampaignDuel({room,players,isCurrent}) {
  const store = await repository.capture(players.map(member => campaignDuelSaveKey(room,member.playerId)));
  if (!isCurrent()) return null;
  const {scratchSaves} = prepareCampaignDuelSnapshot({room,rom:players[0]?.rom,players,store});
  return duelPilot.reserveCampaign({room,players:players.map(member=>member.playerId),scratchSaves});
}
attachMapSocket(server, authenticateRoom, createStoryStore(root), {
  reserveDuel:duelPilot?.reserve,
  prepareCampaignDuel:campaignEnabled && duelPilot ? prepareCampaignDuel : undefined,
  verifyCampaignPair,
});
server.listen(Number(process.env.PORT || 80), process.env.HOST || "0.0.0.0", () => {
  console.info("PokéCoop HTTP port:",server.address().port);
});
