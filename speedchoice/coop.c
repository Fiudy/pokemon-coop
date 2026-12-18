#include "global.h"
#include "coop.h"
#include "event_object_movement.h"
#include "sprite.h"
#include "constants/event_objects.h"
#include "event_data.h"
#include "constants/vars.h"
#include "fieldmap.h"
#include "metatile_behavior.h"
#include "script.h"

EWRAM_DATA volatile struct CoopMailbox gCoopMailbox = {0};
static EWRAM_DATA u8 sLastMapGroup = 0;
static EWRAM_DATA u8 sLastMapNum = 0;
static EWRAM_DATA u32 sLastVersion = 0;
static EWRAM_DATA u32 sLastUpdate = 0;
static EWRAM_DATA u8 sOpenInvitation = 0;

static u32 CoopPlayerAt(s16 x, s16 y, u8 elevation)
{
    u8 i;
    u32 version = gCoopMailbox.version;
    if (!version || (version & 1) ||
        gCoopMailbox.heartbeat - sLastUpdate > 45)
        return 0;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        const volatile struct CoopRemotePlayer *peer = &gCoopMailbox.players[i];
        if (peer->active && peer->mapGroup == gSaveBlock1Ptr->location.mapGroup &&
            peer->mapNum == gSaveBlock1Ptr->location.mapNum && peer->x == x &&
            peer->y == y && (peer->elevation == elevation || !peer->elevation || !elevation))
            return gCoopMailbox.version == version ? peer->playerHash : 0;
    }
    return 0;
}

bool8 CoopPlayerBlocks(s16 x, s16 y, u8 elevation)
{
    u8 i, behavior;
    const struct MapEvents *events = gMapHeader.events;
    if (!CoopPlayerAt(x, y, elevation))
        return FALSE;
    for (i = 0; events && i < events->warpCount; i++)
        if (events->warps[i].x + 7 == x && events->warps[i].y + 7 == y)
            return FALSE;
    behavior = MapGridGetMetatileBehaviorAt(x, y);
    return !MetatileBehavior_IsForcedMovementTile(behavior) &&
           !MetatileBehavior_IsDirectionalStairWarp(behavior) &&
           !MetatileBehavior_IsWarpDoor(behavior) &&
           !MetatileBehavior_IsNonAnimDoor(behavior) &&
           !MetatileBehavior_IsFallWarp(behavior);
}

bool8 CoopOpenInteraction(s16 x, s16 y, u8 elevation)
{
    extern const u8 CoopPlayerMenu[];
    u32 target = CoopPlayerAt(x, y, elevation);
    if (!target)
        return FALSE;
    gCoopMailbox.interactionTarget = target;
    ScriptContext1_SetupScript(CoopPlayerMenu);
    return TRUE;
}

void CoopSendInteraction(void)
{
    if (gSpecialVar_Result < 3)
    {
        gCoopMailbox.interactionMode = gSpecialVar_Result + 1;
        gCoopMailbox.interactionSequence++;
    }
}

u16 CoopInviteTrainerPartner(void)
{
    u8 i;
    s16 x, y;
    u32 version = gCoopMailbox.version;
    const struct ObjectEvent *player = &gObjectEvents[gPlayerAvatar.objectEventId];
    if (!version || (version & 1) || gCoopMailbox.heartbeat - sLastUpdate > 45)
        return FALSE;
    x = player->currentCoords.x;
    y = player->currentCoords.y;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        const volatile struct CoopRemotePlayer *peer = &gCoopMailbox.players[i];
        s16 dx = x - peer->x, dy = y - peer->y;
        if (peer->active && !peer->flags && peer->movementState != 5 &&
            peer->mapGroup == gSaveBlock1Ptr->location.mapGroup &&
            peer->mapNum == gSaveBlock1Ptr->location.mapNum &&
            dx >= -4 && dx <= 4 && dy >= -4 && dy <= 4 &&
            gCoopMailbox.version == version)
        {
            gCoopMailbox.interactionTarget = peer->playerHash;
            gCoopMailbox.interactionMode = 4;
            gCoopMailbox.interactionSequence++;
            return TRUE;
        }
    }
    return FALSE;
}

u16 CoopInvitationMode(void)
{
    return gCoopMailbox.incomingMode;
}

void CoopAnswerInvitation(void)
{
    gCoopMailbox.incomingAnswer = gSpecialVar_Result == 1 ? 1 : 2;
    gCoopMailbox.answeredSequence = sOpenInvitation;
}

struct RemoteMotion
{
    u32 playerHash;
    s16 x, y;
    s8 dx, dy;
};

static EWRAM_DATA struct RemoteMotion sMotion[COOP_MAX_REMOTE_PLAYERS] = {0};

u16 CoopStarterGate(void)
{
    u8 starter = gSpecialVar_0x8004;
    if (!gCoopMailbox.storyVersion || gCoopMailbox.myStarterClaim == starter)
        return 1;
    if (starter < 1 || starter > 3 ||
        (gCoopMailbox.startersTakenMask & (1 << (starter - 1))) ||
        gCoopMailbox.myStarterClaim)
        return 0;
    return 2;
}

u16 CoopRequestStarter(void)
{
    u16 result = CoopStarterGate();
    gCoopMailbox.starterRequest = result == 2 ? gSpecialVar_0x8004 : 0;
    return result;
}

void CoopCancelStarter(void)
{
    gCoopMailbox.starterRequest = 0;
}

u16 CoopSharedStory(void)
{
    return (gCoopMailbox.storyFlagsMask & gSpecialVar_0x8004) != 0;
}

static void RemoteSpriteCallback(struct Sprite *sprite)
{
    UpdateObjectEventSpriteSubpriorityAndVisibility(sprite);
}

void CoopSuspend(void)
{
    u8 i;
    for (i = 0; i < MAX_SPRITES; i++)
        if (gSprites[i].inUse && gSprites[i].callback == RemoteSpriteCallback)
            DestroySprite(&gSprites[i]);
}

void CoopUpdate(void)
{
    u8 i;
    u8 mapGroup = gSaveBlock1Ptr->location.mapGroup;
    u8 mapNum = gSaveBlock1Ptr->location.mapNum;
    u32 version;
    u32 heartbeat;
    struct CoopRemotePlayer players[COOP_MAX_REMOTE_PLAYERS];

    gCoopMailbox.magic = COOP_MAGIC;
    gCoopMailbox.signature = 0x4557524D;
    heartbeat = ++gCoopMailbox.heartbeat;
    gCoopMailbox.route1IntroDone = VarGet(VAR_MAP_SCENE_PALLET_TOWN_OAK) != 0;
    if (mapGroup != sLastMapGroup || mapNum != sLastMapNum)
    {
        CoopSuspend();
        sLastMapGroup = mapGroup;
        sLastMapNum = mapNum;
    }

    version = gCoopMailbox.version;
    if (version == 0 || (version & 1))
        return;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
        players[i] = gCoopMailbox.players[i];
    if (gCoopMailbox.version != version)
        return;
    gCoopMailbox.ackVersion = version;
    if (gCoopMailbox.incomingMode && gCoopMailbox.incomingSequence != sOpenInvitation &&
        !ScriptContext2_IsEnabled())
    {
        extern const u8 CoopIncomingMenu[];
        sOpenInvitation = gCoopMailbox.incomingSequence;
        ScriptContext1_SetupScript(CoopIncomingMenu);
    }
    if (sLastVersion != version)
    {
        sLastVersion = version;
        sLastUpdate = heartbeat;
    }
    if (heartbeat - sLastUpdate > 90)
    {
        CoopSuspend();
        return;
    }

    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        struct CoopRemotePlayer *peer = &players[i];
        struct RemoteMotion *motion = &sMotion[i];
        struct Sprite *sprite = NULL;
        u8 id, facing, graphics, anim;
        s16 x, y;
        bool8 visible = peer->active && peer->mapGroup == mapGroup && peer->mapNum == mapNum;
        visible = visible && peer->x >= 0 && peer->x <= 1024 && peer->y >= 0 && peer->y <= 1024;
        for (id = 0; id < MAX_SPRITES; id++)
        {
            if (gSprites[id].inUse && gSprites[id].callback == RemoteSpriteCallback && gSprites[id].data[0] == i)
            {
                sprite = &gSprites[id];
                break;
            }
        }
        graphics = peer->gender ? OBJ_EVENT_GFX_GREEN_NORMAL : OBJ_EVENT_GFX_RED_NORMAL;
        if (peer->movementState == 3)
            graphics++;
        else if (peer->movementState == 4)
            graphics += 2;
        if (sprite && (!visible || sprite->data[5] != graphics ||
                       sprite->data[1] != (peer->elevation & 15) ||
                       motion->playerHash != peer->playerHash))
        {
            DestroySprite(sprite);
            sprite = NULL;
        }
        if (!visible)
            continue;
        facing = peer->facing >= 1 && peer->facing <= 4 ? peer->facing : 1;
        if (!sprite)
        {
            id = sprite_new(graphics, i, peer->x - 7, peer->y - 7, peer->elevation & 15, facing);
            if (id == MAX_SPRITES)
                continue;
            sprite = &gSprites[id];
            sprite->callback = RemoteSpriteCallback;
            sprite->data[5] = graphics;
            motion->playerHash = peer->playerHash;
            motion->x = peer->x;
            motion->y = peer->y;
            motion->dx = motion->dy = 0;
        }
        else if (motion->x != peer->x || motion->y != peer->y)
        {
            s16 dx = motion->x - peer->x;
            s16 dy = motion->y - peer->y;
            bool8 step = (dy == 0 && (dx == 1 || dx == -1)) ||
                         (dx == 0 && (dy == 1 || dy == -1));
            motion->dx = step ? dx * 16 : 0;
            motion->dy = step ? dy * 16 : 0;
            motion->x = peer->x;
            motion->y = peer->y;
        }
        x = peer->x;
        y = peer->y;
        sub_8063BC4(&x, &y, 8, 16);
        sprite->pos1.x = x + motion->dx;
        sprite->pos1.y = y + motion->dy + sprite->centerToCornerVecY;
        anim = (peer->movementState >= 1 && peer->movementState <= 3) ||
            motion->dx || motion->dy
            ? GetMoveDirectionAnimNum(facing) : GetFaceDirectionAnimNum(facing);
        if (motion->dx) motion->dx += (motion->dx < 0) ? 2 : -2;
        if (motion->dy) motion->dy += (motion->dy < 0) ? 2 : -2;
        if (sprite->animNum != anim)
            StartSpriteAnim(sprite, anim);
        RemoteSpriteCallback(sprite);
    }
}
