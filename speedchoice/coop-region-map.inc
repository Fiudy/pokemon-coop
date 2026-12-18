// Included only by the patched native Region Map translation unit.
#define COOP_MAP_TAG 0x7C10
#define COOP_MAP_SNAPSHOT_TTL 180

static const u32 sCoopMapDotTiles[24] = {
    // Trainer: cap brim, lit face and shoulders.
    0x00111100, 0x01222210, 0x11111111, 0x01333310,
    0x00133100, 0x00111100, 0x01222210, 0x11111111,
    // Distant teammate: amber, open-centered wayfinding pin.
    0x00011000, 0x01444410, 0x14400441, 0x14000041,
    0x01400410, 0x00144100, 0x00014000, 0x00010000,
    // Nearby teammates: two outlined trainer busts side-by-side.
    0x01100110, 0x13211321, 0x13311331, 0x01100110,
    0x11111111, 0x12211221, 0x12311231, 0x01100110
};
static const u16 sCoopMapDotPalette[16] = {
    0, RGB(2, 7, 10), RGB(6, 23, 25), RGB(5, 31, 31), RGB(31, 22, 3)
};
static const struct OamData sCoopMapDotOam = {
    .shape = SPRITE_SHAPE(8x8),
    .size = SPRITE_SIZE(8x8),
    .priority = 2
};
static const union AnimCmd sCoopMapDotAnim[] = {
    ANIMCMD_FRAME(0, 1),
    ANIMCMD_END
};
static const union AnimCmd sCoopMapRingAnim[] = {
    ANIMCMD_FRAME(1, 1),
    ANIMCMD_END
};
static const union AnimCmd sCoopMapNearbyAnim[] = {
    ANIMCMD_FRAME(2, 1),
    ANIMCMD_END
};
static const union AnimCmd *const sCoopMapDotAnims[] = {
    sCoopMapDotAnim, sCoopMapRingAnim, sCoopMapNearbyAnim
};
static const struct SpriteTemplate sCoopMapDotTemplate = {
    .tileTag = COOP_MAP_TAG,
    .paletteTag = COOP_MAP_TAG,
    .oam = &sCoopMapDotOam,
    .anims = sCoopMapDotAnims,
    .images = NULL,
    .affineAnims = gDummySpriteAffineAnimTable,
    .callback = SpriteCallbackDummy
};
static EWRAM_DATA u8 sCoopMapMarkerIds[COOP_MAX_REMOTE_PLAYERS + 2] = {0};
static EWRAM_DATA u8 sCoopMapMarkerCount = 0;
static EWRAM_DATA bool8 sCoopMapResources = 0;
static EWRAM_DATA u32 sCoopMapVersion = 0;
static EWRAM_DATA u16 sCoopMapAge = 0;
static EWRAM_DATA u8 sCoopMapDistance = 0;
static EWRAM_DATA u8 sCoopMapSections[COOP_MAX_REMOTE_PLAYERS] = {0};

static void CoopFreeTownMap(void)
{
    while (sCoopMapMarkerCount)
        DestroySprite(&gSprites[sCoopMapMarkerIds[--sCoopMapMarkerCount]]);
    if (sCoopMapResources)
    {
        FreeSpriteTilesByTag(COOP_MAP_TAG);
        FreeSpritePaletteByTag(COOP_MAP_TAG);
        sCoopMapResources = FALSE;
    }
}

static void CoopBeginTownMap(u8 type)
{
    u8 i;
    if (type != REGIONMAP_TYPE_NORMAL)
        return;
    CoopInitMapMailbox();
    sCoopMapVersion = 0;
    sCoopMapDistance = 0;
    sCoopMapAge = COOP_MAP_SNAPSHOT_TTL;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
        sCoopMapSections[i] = 0xff;
}

static bool8 CoopTownMapPoint(u8 section, s16 *x, s16 *y)
{
    unsigned int index = section - MAPSECS_KANTO;
    u8 width, height;
    if (section >= MAPSECS_SEVII_123 || index >= NELEMS(sMapSectionDimensions)
        || index >= NELEMS(sMapSectionTopLeftCorners))
        return FALSE;
    width = sMapSectionDimensions[index][0];
    height = sMapSectionDimensions[index][1];
    if (!width || !height)
        return FALSE;
    *x = 8 * (sMapSectionTopLeftCorners[index][0] + (width - 1) / 2) + 36;
    *y = 8 * (sMapSectionTopLeftCorners[index][1] + (height - 1) / 2) + 36;
    if (*x == 8 * GetPlayerIconX() + 36 && *y == 8 * GetPlayerIconY() + 36)
        *x += 6;
    return *x >= 4 && *x < DISPLAY_WIDTH - 4 && *y >= 4 && *y < DISPLAY_HEIGHT - 4;
}

static void CoopPlaceTownMapDot(s16 x, s16 y, u8 anim)
{
    u8 id;
    const struct SpriteSheet tiles = {sCoopMapDotTiles, sizeof(sCoopMapDotTiles), COOP_MAP_TAG};
    const struct SpritePalette palette = {sCoopMapDotPalette, COOP_MAP_TAG};
    if (!sCoopMapResources)
    {
        if (LoadSpriteSheet(&tiles) == 0xffff)
            return;
        if (LoadSpritePalette(&palette) == 0xff)
        {
            FreeSpriteTilesByTag(COOP_MAP_TAG);
            return;
        }
        sCoopMapResources = TRUE;
    }
    id = CreateSprite(&sCoopMapDotTemplate, x, y, 1);
    if (id >= MAX_SPRITES)
        return;
    StartSpriteAnim(&gSprites[id], anim);
    sCoopMapMarkerIds[sCoopMapMarkerCount++] = id;
}

static void CoopDrawTownMap(const u8 *sections, u8 distance)
{
    u8 i, j;
    s16 x, y;
    u16 localSection = GetPlayerCurrentMapSectionId();
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        if ((distance && sections[i] == localSection) || !CoopTownMapPoint(sections[i], &x, &y))
            continue;
        for (j = 0; j < sCoopMapMarkerCount; j++)
        {
            const struct Sprite *other = &gSprites[sCoopMapMarkerIds[j]];
            if (other->pos1.x == x && other->pos1.y == y)
                break;
        }
        if (j == sCoopMapMarkerCount)
            CoopPlaceTownMapDot(x, y, 0);
    }
    x = 8 * GetPlayerIconX() + 36;
    y = 8 * GetPlayerIconY() + 36;
    if (distance & 1)
        CoopPlaceTownMapDot(x >= 14 ? x - 10 : x + 10, y, 2);
    if (distance & 2)
        CoopPlaceTownMapDot(x < DISPLAY_WIDTH - 14 ? x + 10 : x - 10, y, 1);
}
static void CoopUpdateTownMap(void)
{
    u8 sections[COOP_MAX_REMOTE_PLAYERS];
    u8 i, distance;
    bool8 changed;
    u32 version;
    if (sRegionMap == NULL || sRegionMap->type != REGIONMAP_TYPE_NORMAL
        || GetSelectedRegionMap() != REGIONMAP_KANTO || sRegionMap->mainState != 3
        || !FuncIsActiveTask(Task_RegionMap) || gPaletteFade.active)
    {
        CoopFreeTownMap();
        return;
    }

    if (sCoopMapAge < COOP_MAP_SNAPSHOT_TTL)
        sCoopMapAge++;
    version = gCoopMailbox.version;
    if (gCoopMailbox.mapMagic == COOP_MAP_MAGIC && version != sCoopMapVersion && version && !(version & 1))
    {
        for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
            sections[i] = gCoopMailbox.peerSections[i];
        distance = gCoopMailbox.localPeerDistance & 3;
        if (gCoopMailbox.version == version)
        {
            changed = sCoopMapDistance != distance;
            for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
                if (sCoopMapSections[i] != sections[i])
                    changed = TRUE;
            if (changed)
            {
                CoopFreeTownMap();
                for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
                    sCoopMapSections[i] = sections[i];
                sCoopMapDistance = distance;
            }
            sCoopMapVersion = version;
            sCoopMapAge = 0;
            if (sCoopMapMarkerCount == 0)
                CoopDrawTownMap(sCoopMapSections, sCoopMapDistance);
        }
    }
    if (sCoopMapAge >= COOP_MAP_SNAPSHOT_TTL)
        CoopFreeTownMap();
}
