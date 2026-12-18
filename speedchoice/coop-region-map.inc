// Included only by the patched native Region Map translation unit.
#define COOP_MAP_TAG 0x7C10
#define COOP_MAP_FACE_TAG 0x7C11
#define COOP_MAP_BADGE_NONE 0xff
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
static EWRAM_DATA u8 sCoopMapBadgeIds[COOP_MAX_REMOTE_PLAYERS + 2] = {0};
static EWRAM_DATA u8 sCoopMapFaceResources = 0;
static EWRAM_DATA bool8 sCoopMapResources = 0;
static EWRAM_DATA u32 sCoopMapVersion = 0;
static EWRAM_DATA u16 sCoopMapAge = 0;
static EWRAM_DATA u8 sCoopMapDistance = 0;
static EWRAM_DATA u8 sCoopMapSections[COOP_MAX_REMOTE_PLAYERS] = {0};
static EWRAM_DATA u8 sCoopMapGenders[COOP_MAX_REMOTE_PLAYERS + 2] = {0};

static void CoopFreeTownMap(void)
{
    u8 gender;
    while (sCoopMapMarkerCount)
    {
        sCoopMapMarkerCount--;
        DestroySprite(&gSprites[sCoopMapMarkerIds[sCoopMapMarkerCount]]);
        if (sCoopMapBadgeIds[sCoopMapMarkerCount] != COOP_MAP_BADGE_NONE)
            DestroySprite(&gSprites[sCoopMapBadgeIds[sCoopMapMarkerCount]]);
    }
    for (gender = 0; gender < 2; gender++)
    {
        if (sCoopMapFaceResources & (1 << gender))
        {
            FreeSpriteTilesByTag(COOP_MAP_FACE_TAG + gender);
            FreeSpritePaletteByTag(COOP_MAP_FACE_TAG + gender);
        }
    }
    sCoopMapFaceResources = 0;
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
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS + 2; i++)
        sCoopMapGenders[i] = 0xff;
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
        *x += 16;
    return *x >= 4 && *x < DISPLAY_WIDTH - 4 && *y >= 4 && *y < DISPLAY_HEIGHT - 4;
}

static u8 CoopCreateTownMapBadge(s16 x, s16 y, u8 anim)
{
    u8 id;
    const struct SpriteSheet tiles = {sCoopMapDotTiles, sizeof(sCoopMapDotTiles), COOP_MAP_TAG};
    const struct SpritePalette palette = {sCoopMapDotPalette, COOP_MAP_TAG};
    if (!sCoopMapResources)
    {
        LoadSpriteSheet(&tiles);
        if (GetSpriteTileStartByTag(COOP_MAP_TAG) == 0xffff)
            return MAX_SPRITES;
        if (LoadSpritePalette(&palette) == 0xff)
        {
            FreeSpriteTilesByTag(COOP_MAP_TAG);
            return MAX_SPRITES;
        }
        sCoopMapResources = TRUE;
    }
    id = CreateSprite(&sCoopMapDotTemplate, x, y, 1);
    if (id >= MAX_SPRITES)
        return MAX_SPRITES;
    StartSpriteAnim(&gSprites[id], anim);
    return id;
}

static u8 CoopCreateTownMapFace(s16 x, s16 y, u8 gender)
{
    u16 tag = COOP_MAP_FACE_TAG + gender;
    u32 tiles[32];
    struct SpriteSheet sheet = {tiles, sizeof(tiles), tag};
    struct SpritePalette palette = {gender ? sPlayerIcon_LeafPal : sPlayerIcon_RedPal, tag};
    struct SpriteTemplate template = {
        .tileTag = tag,
        .paletteTag = tag,
        .oam = &sOamData_PlayerIcon,
        .anims = sAnims_PlayerIcon,
        .images = NULL,
        .affineAnims = gDummySpriteAffineAnimTable,
        .callback = SpriteCallbackDummy
    };
    if (!(sCoopMapFaceResources & (1 << gender)))
    {
        LZ77UnCompWram(gender ? sPlayerIcon_Leaf : sPlayerIcon_Red, tiles);
        LoadSpriteSheet(&sheet);
        if (GetSpriteTileStartByTag(tag) == 0xffff)
            return MAX_SPRITES;
        if (LoadSpritePalette(&palette) == 0xff)
        {
            FreeSpriteTilesByTag(tag);
            return MAX_SPRITES;
        }
        sCoopMapFaceResources |= 1 << gender;
    }
    return CreateSprite(&template, x, y, 3);
}

static void CoopPlaceTownMapMarker(s16 x, s16 y, u8 anim, u8 gender)
{
    u8 face = MAX_SPRITES;
    u8 badge = MAX_SPRITES;
    if (gender <= 1)
        face = CoopCreateTownMapFace(x, y, gender);
    if (face < MAX_SPRITES)
        badge = CoopCreateTownMapBadge(x + 6, y - 6, anim);
    else
        face = CoopCreateTownMapBadge(x, y, anim);
    if (face >= MAX_SPRITES)
        return;
    sCoopMapMarkerIds[sCoopMapMarkerCount] = face;
    sCoopMapBadgeIds[sCoopMapMarkerCount++] = badge < MAX_SPRITES ? badge : COOP_MAP_BADGE_NONE;
}
static void CoopDrawTownMap(const u8 *sections, const u8 *genders, u8 distance)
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
            CoopPlaceTownMapMarker(x, y, 0, genders[i]);
    }
    x = 8 * GetPlayerIconX() + 36;
    y = 8 * GetPlayerIconY() + 36;
    if (distance & 1)
        CoopPlaceTownMapMarker(x >= 24 ? x - 16 : x + 16, y, 2, genders[COOP_MAX_REMOTE_PLAYERS]);
    if (distance & 2)
        CoopPlaceTownMapMarker(x < DISPLAY_WIDTH - 24 ? x + 16 : x - 16, y, 1, genders[COOP_MAX_REMOTE_PLAYERS + 1]);
}
static void CoopUpdateTownMap(void)
{
    u8 sections[COOP_MAX_REMOTE_PLAYERS];
    u8 genders[COOP_MAX_REMOTE_PLAYERS + 2];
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
        {
            sections[i] = gCoopMailbox.peerSections[i];
            genders[i] = gCoopMailbox.peerGenders[i];
        }
        genders[COOP_MAX_REMOTE_PLAYERS] = gCoopMailbox.nearPeerGender;
        genders[COOP_MAX_REMOTE_PLAYERS + 1] = gCoopMailbox.farPeerGender;
        distance = gCoopMailbox.localPeerDistance & 3;
        if (gCoopMailbox.version == version)
        {
            changed = sCoopMapDistance != distance;
            for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
                if (sCoopMapSections[i] != sections[i])
                    changed = TRUE;
            for (i = 0; i < COOP_MAX_REMOTE_PLAYERS + 2; i++)
                if (sCoopMapGenders[i] != genders[i])
                    changed = TRUE;
            if (changed)
            {
                CoopFreeTownMap();
                for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
                    sCoopMapSections[i] = sections[i];
                for (i = 0; i < COOP_MAX_REMOTE_PLAYERS + 2; i++)
                    sCoopMapGenders[i] = genders[i];
                sCoopMapDistance = distance;
            }
            sCoopMapVersion = version;
            sCoopMapAge = 0;
            if (sCoopMapMarkerCount == 0)
                CoopDrawTownMap(sCoopMapSections, sCoopMapGenders, sCoopMapDistance);
        }
    }
    if (sCoopMapAge >= COOP_MAP_SNAPSHOT_TTL)
        CoopFreeTownMap();
}
