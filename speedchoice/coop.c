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
#define COOP_MAILBOX_OFFSET(member) ((u32)&((struct CoopMailbox *)0)->member)

typedef char CoopMailboxPreserveSize[(COOP_MAILBOX_OFFSET(uxMagic) == 164) ? 1 : -1];
typedef char CoopMailboxUXSize[(sizeof(struct CoopMailbox) == 316) ? 1 : -1];
typedef char CoopMailboxPeerNamesOffset[(COOP_MAILBOX_OFFSET(peerNames) == 168) ? 1 : -1];
typedef char CoopMailboxIncomingNameOffset[(COOP_MAILBOX_OFFSET(incomingName) == 272) ? 1 : -1];
typedef char CoopMailboxFeedbackOffset[(COOP_MAILBOX_OFFSET(feedbackSequence) == 285
    && COOP_MAILBOX_OFFSET(feedbackKind) == 286) ? 1 : -1];


typedef char CoopMailboxGenderOffset[(COOP_MAILBOX_OFFSET(peerGenders) == 304
    && COOP_MAILBOX_OFFSET(nearPeerGender) == 312 && COOP_MAILBOX_OFFSET(farPeerGender) == 313) ? 1 : -1];
EWRAM_DATA volatile struct CoopMailbox gCoopMailbox = {0};
typedef char CoopMailboxMapOffset[(COOP_MAILBOX_OFFSET(mapMagic) == 288
    && COOP_MAILBOX_OFFSET(peerSections) == 292 && COOP_MAILBOX_OFFSET(localPeerDistance) == 300 && sizeof(struct CoopMailbox) == 316) ? 1 : -1];

void CoopInitMapMailbox(void)
{
    u8 i;
    if (gCoopMailbox.mapMagic == COOP_MAP_MAGIC)
        return;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        gCoopMailbox.peerSections[i] = 0xff;
        gCoopMailbox.peerGenders[i] = 0xff;
    }
    gCoopMailbox.localPeerDistance = 0;
    gCoopMailbox.nearPeerGender = 0xff;
    gCoopMailbox.farPeerGender = 0xff;
    gCoopMailbox.mapMagic = COOP_MAP_MAGIC;
}

static EWRAM_DATA u8 sLastMapGroup = 0;
static EWRAM_DATA u8 sLastMapNum = 0;
static EWRAM_DATA u32 sLastVersion = 0;
static EWRAM_DATA u32 sLastUpdate = 0;
static EWRAM_DATA u8 sOpenInvitation = 0;
static EWRAM_DATA u8 sOpenInvitationMode = 0;
static EWRAM_DATA u8 sLastFeedback = 0;
static EWRAM_DATA u8 sFeedbackKind = 0;
static EWRAM_DATA bool8 sDuelPending = FALSE;
static EWRAM_DATA u32 sDuelRequestedAt = 0;
static const u8 sCoopAnonymous[] = _("Jogador");

static void CoopCopyName(const volatile u8 *source)
{
    u8 i, ascii;
    for (i = 0; source && i < COOP_UX_NAME_BYTES - 1; i++)
    {
        ascii = source[i];
        if (!ascii)
            break;
        if (ascii >= 'A' && ascii <= 'Z')
            gStringVar1[i] = 0xBB + ascii - 'A';
        else if (ascii >= 'a' && ascii <= 'z')
            gStringVar1[i] = 0xD5 + ascii - 'a';
        else if (ascii >= '0' && ascii <= '9')
            gStringVar1[i] = 0xA1 + ascii - '0';
        else if (ascii == '-' || ascii == '_')
            gStringVar1[i] = 0xAE;
        else
            gStringVar1[i] = 0;
    }
    if (i == 0)
        for (; sCoopAnonymous[i] != 0xFF; i++)
            gStringVar1[i] = sCoopAnonymous[i];
    gStringVar1[i] = 0xFF;
}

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
    u8 i;
    u32 version = gCoopMailbox.version;
    u32 target = CoopPlayerAt(x, y, elevation);
    if (!target)
        return FALSE;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
        if (gCoopMailbox.players[i].active && gCoopMailbox.players[i].playerHash == target)
            break;
    CoopCopyName(i < COOP_MAX_REMOTE_PLAYERS ? gCoopMailbox.peerNames[i] : NULL);
    if (version != gCoopMailbox.version)
        return FALSE;
    gCoopMailbox.interactionTarget = target;
    ScriptContext1_SetupScript(CoopPlayerMenu);
    return TRUE;
}

static u16 CoopSendInteractionMode(u8 mode)
{
    if (sDuelPending && gCoopMailbox.heartbeat - sDuelRequestedAt < 1920)
        return FALSE;
    sDuelPending = TRUE;
    sDuelRequestedAt = gCoopMailbox.heartbeat;
    gCoopMailbox.interactionMode = mode;
    gCoopMailbox.interactionSequence++;
    return TRUE;
}

u16 CoopSendInteraction(void)
{
    return CoopSendInteractionMode(2);
}

u16 CoopSendTrade(void)
{
    return CoopSendInteractionMode(1);
}

u16 CoopSendPair(void)
{
    return CoopSendInteractionMode(5);
}

u16 CoopLeavePair(void)
{
    return CoopSendInteractionMode(6);
}

u16 CoopCheckPair(void)
{
    return CoopSendInteractionMode(7);
}

u16 CoopDuelFeedbackKind(void)
{
    return sFeedbackKind;
}

u16 CoopHasNearbyPartner(void)
{
    u8 i;
    u32 version = gCoopMailbox.version;
    const struct ObjectEvent *player;
    if (!version || (version & 1) || gCoopMailbox.heartbeat - sLastUpdate > 45 ||
        gPlayerAvatar.objectEventId >= OBJECT_EVENTS_COUNT)
        return FALSE;
    player = &gObjectEvents[gPlayerAvatar.objectEventId];
    if (!player->active || !player->isPlayer)
        return FALSE;
    for (i = 0; i < COOP_MAX_REMOTE_PLAYERS; i++)
    {
        const volatile struct CoopRemotePlayer *peer = &gCoopMailbox.players[i];
        s32 dx, dy;
        if (!peer->active || !peer->playerHash || peer->flags ||
            peer->mapGroup != gSaveBlock1Ptr->location.mapGroup ||
            peer->mapNum != gSaveBlock1Ptr->location.mapNum ||
            peer->elevation != player->currentElevation)
            continue;
        dx = (s32)player->currentCoords.x - peer->x;
        dy = (s32)player->currentCoords.y - peer->y;
        if ((dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy) <= 4)
            return gCoopMailbox.version == version;
    }
    return FALSE;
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
    return sOpenInvitationMode;
}

void CoopAnswerInvitation(void)
{
    if (gCoopMailbox.incomingMode != sOpenInvitationMode ||
        gCoopMailbox.incomingSequence != sOpenInvitation)
        return;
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
    gCoopMailbox.uxMagic = COOP_UX_MAGIC;
    CoopInitMapMailbox();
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
        u8 mode = gCoopMailbox.incomingMode;
        u8 sequence = gCoopMailbox.incomingSequence;
        CoopCopyName(gCoopMailbox.incomingName);
        if (gCoopMailbox.version == version)
        {
            sOpenInvitation = sequence;
            sOpenInvitationMode = mode;
            ScriptContext1_SetupScript(CoopIncomingMenu);
        }
    }
    else if (gCoopMailbox.feedbackSequence && gCoopMailbox.feedbackSequence != sLastFeedback &&
             !ScriptContext2_IsEnabled())
    {
        extern const u8 CoopDuelFeedbackMenu[];
        u8 sequence = gCoopMailbox.feedbackSequence;
        u8 kind = gCoopMailbox.feedbackKind;
        if (gCoopMailbox.version == version)
        {
            sLastFeedback = sequence;
            if ((kind >= 7 && kind <= 14) ||
                (sDuelPending && gCoopMailbox.heartbeat - sDuelRequestedAt < 1920 && kind >= 1 && kind <= 6))
            {
                sDuelPending = kind == 1;
                sFeedbackKind = kind;
                if (kind != 6)
                    ScriptContext1_SetupScript(CoopDuelFeedbackMenu);
            }
        }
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
